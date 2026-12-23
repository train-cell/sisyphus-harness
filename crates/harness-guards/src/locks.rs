//! Locks for artifacts, projects and local resources (plan §10.6 "one lock per artifact", H9). A lock is an exclusive `flock`
//! on a file below `$APP_HOME/run/locks/`, so the system lets it go when its holder dies, however it dies.
//!
//! Two holders never wait for each other: everybody takes locks in one order, projects first, then artifacts, then resources,
//! and whoever holds one can only ask for a later one.

use crate::error::{Code, GuardError, Result};
use harness_store::fsx;
use harness_store::names::fold_key;
use nix::errno::Errno;
use nix::fcntl::{Flock, FlockArg, OFlag};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Nobody waits longer than this for a lock. Longer work comes back later.
pub const LONGEST_WAIT: Duration = Duration::from_secs(300);
const LONGEST_NAME: usize = 256;
const LONGEST_OWNER: usize = 128;
/// So many locks at once are a mistake, not a task.
const MOST_LOCKS: usize = 32;
const FIRST_PAUSE: Duration = Duration::from_millis(5);
const LONGEST_PAUSE: Duration = Duration::from_millis(100);

/// What a lock is for. The order of the names is the order in which locks are taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Project,
    Artifact,
    /// Something of this computer that only one may use, for example the model server.
    Resource,
}

impl Kind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Artifact => "artifact",
            Self::Resource => "resource",
        }
    }
}

/// One lock. Names that would be one folder on a disk that ignores case are one lock.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct LockName {
    kind: Kind,
    key: String,
}

impl LockName {
    pub fn new(kind: Kind, name: &str) -> Result<Self> {
        let is_name = !name.trim().is_empty()
            && name.chars().count() <= LONGEST_NAME
            && !name.chars().any(char::is_control);
        if !is_name {
            return Err(GuardError::new(
                Code::InvalidInput,
                "the name of a lock is one short line",
            ));
        }
        Ok(Self {
            kind,
            key: fold_key(name),
        })
    }

    #[must_use]
    pub const fn kind(&self) -> Kind {
        self.kind
    }

    #[must_use]
    pub fn name(&self) -> &str {
        &self.key
    }

    /// The file of this lock. The name goes in as a digest, so it can be long, Greek or full of slashes.
    fn file(&self) -> String {
        let digest = Sha256::digest(self.key.as_bytes());
        let digest: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        format!("{}-{digest}.lock", self.kind.as_str())
    }
}

/// A wish for locks.
pub struct Request<'a> {
    pub names: &'a [LockName],
    /// What the same caller holds already.
    pub already_held: &'a [LockName],
    /// Who asks, for the message to the next one.
    pub owner: &'a str,
    pub wait: Duration,
    /// Asked while waiting. True ends the waiting, for example because the program stops.
    pub give_up: &'a dyn Fn() -> bool,
}

/// What the file of a lock says about its holder. It is only for people: what counts is the `flock`.
#[derive(Debug, Serialize, Deserialize)]
struct Holder {
    owner: String,
    pid: u32,
    since_ms: u64,
}

/// Locks that are held. They are let go when this value ends.
#[derive(Debug)]
pub struct Held {
    names: Vec<LockName>,
    files: Vec<(PathBuf, Flock<File>)>,
}

impl Held {
    /// The locks in their order.
    #[must_use]
    pub fn names(&self) -> &[LockName] {
        &self.names
    }

    /// False when somebody took a lock file away, so that another program could take the same lock. Work that cannot be undone
    /// asks this right before it.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.files.iter().all(|(path, file)| is_at(path, file))
    }
}

/// True when the open file is still the one with this name.
fn is_at(path: &Path, file: &File) -> bool {
    match (file.metadata(), fs::symlink_metadata(path)) {
        (Ok(open), Ok(named)) => open.dev() == named.dev() && open.ino() == named.ino(),
        _ => false,
    }
}

/// The locks of one app home.
#[derive(Debug, Clone)]
pub struct Locks {
    folder: PathBuf,
}

fn failed(what: &str) -> GuardError {
    GuardError::new(Code::Internal, format!("a lock file cannot be {what}"))
}

impl Locks {
    pub fn open(home: &Path) -> Result<Self> {
        let folder = home.join("run").join("locks");
        fsx::create_private_dir(&folder).map_err(|_| failed("made"))?;
        Ok(Self { folder })
    }

    /// Takes all the locks of a request, or none. They are taken in the one order, whatever order the request has.
    pub fn acquire(&self, request: &Request<'_>) -> Result<Held> {
        let invalid = |why| Err(GuardError::new(Code::InvalidInput, why));
        let owner = request.owner;
        if owner.trim().is_empty()
            || owner.chars().count() > LONGEST_OWNER
            || owner.chars().any(char::is_control)
        {
            return invalid("the owner of a lock is one short line");
        }
        if request.names.is_empty() || request.names.len() > MOST_LOCKS {
            return invalid("a request names one to 32 locks");
        }
        if request.wait > LONGEST_WAIT {
            return invalid("nobody waits longer than five minutes for a lock");
        }
        let mut names = request.names.to_vec();
        names.sort();
        names.dedup();
        let last = request.already_held.iter().max();
        if last.is_some_and(|last| names[0] <= *last) {
            return Err(GuardError::new(
                Code::LockOrder,
                "this lock comes before one that you hold; let go first, then take all of them at once",
            ));
        }
        let begin = Instant::now();
        let mut files = Vec::with_capacity(names.len());
        for name in &names {
            // An early end drops the files that were locked so far, and with them the locks.
            files.push(self.take(name, request, begin)?);
        }
        Ok(Held { names, files })
    }

    fn take(
        &self,
        name: &LockName,
        request: &Request<'_>,
        begin: Instant,
    ) -> Result<(PathBuf, Flock<File>)> {
        let path = self.folder.join(name.file());
        let mut pause = FIRST_PAUSE;
        loop {
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .mode(fsx::PRIVATE_FILE)
                .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
                .open(&path)
                .map_err(|_| failed("opened"))?;
            match Flock::lock(file, FlockArg::LockExclusiveNonblock) {
                Ok(mut file) => {
                    // The file could have been taken away between opening and locking. Then the lock is on a file without a
                    // name, and the next one would get another lock.
                    if is_at(&path, &file) {
                        // intentionally ignored: the text is only for the message to the next one, and on a full disk a
                        // rollback still needs its lock.
                        let _ = write_holder(&mut file, request.owner);
                        return Ok((path, file));
                    }
                }
                Err((mut file, Errno::EWOULDBLOCK)) => {
                    let left = request.wait.saturating_sub(begin.elapsed());
                    if left.is_zero() || (request.give_up)() {
                        return Err(GuardError::new(
                            Code::Locked,
                            format!(
                                "the {} {} is locked{}",
                                name.kind.as_str(),
                                name.key,
                                holder_of(&mut file)
                            ),
                        ));
                    }
                    std::thread::sleep(pause.min(left));
                    pause = (pause * 2).min(LONGEST_PAUSE);
                }
                Err(_) => return Err(failed("locked")),
            }
        }
    }
}

fn write_holder(file: &mut File, owner: &str) -> std::io::Result<()> {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    let holder = Holder {
        owner: owner.to_owned(),
        pid: std::process::id(),
        since_ms: since.map_or(0, |time| {
            u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
        }),
    };
    file.set_len(0)?;
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&serde_json::to_vec(&holder)?)
}

/// Who holds it, as far as the file says. Between locking and writing it can say nothing, or name the one before.
fn holder_of(file: &mut File) -> String {
    let mut text = String::new();
    let read = file.take(4096).read_to_string(&mut text);
    let holder = read
        .ok()
        .and_then(|_| serde_json::from_str::<Holder>(&text).ok());
    holder.map_or(String::new(), |holder| {
        format!(" by {} (process {})", holder.owner, holder.pid)
    })
}
