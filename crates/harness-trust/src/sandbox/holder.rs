//! The life of a container (D71). A container is a child of Docker and not of the kernel: when the kernel dies, when somebody says stop or
//! when `docker run` is killed, it goes on. So a second process, the holder, stands between the kernel and `docker run`.
//!
//! The kernel holds the only write end of the input of the holder. When that closes, whyever, the holder ends `docker run`, removes the
//! container and looks until it is gone. Then it removes the folder with the record, and only that is the proof that nothing is left.
//!
//! The record is on the disk before anything starts. A kernel that starts looks through the records that are left (`sweep`): holder and
//! kernel can be killed together, and the power can go. A container without the label of the home in its record is never touched.
//!
//! A `docker run` that has lost its holder goes on, and it can still ask for a container. It holds a file of the record locked for as long as
//! it lives (`ASKS`), so whoever looks after the container knows of it without a process id.

use super::client::Client;
use super::container::{self, Container, PREFIX, number};
use super::plan::Plan;
use super::run::{Captured, End, Outcome, Stop, teardown, watch};
use super::streams::only_streams;
use super::wall::unavailable;
use crate::error::{Code, Result, TrustError, io_error};
use harness_protocol::contracts_generated::place_generated::PlaceContainer;
use nix::fcntl::{Flock, FlockArg};
use nix::sys::signal::{Signal, raise};
use serde::{Deserialize, Serialize};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

/// The word that makes a program the holder of the container whose folder comes after it.
pub const WORD: &str = "container-holder";
const RECORD: &str = "record.json";
/// `docker run` has this file locked until it ends, whoever ends it. The holder takes the file away when it has seen the end.
const ASKS: &str = "asks";
/// Here the holder writes why it could not start `docker run`. Then nothing has begun.
const NOT_BEGUN: &str = "not-begun";
/// The empty folder that `docker` has as its home.
const HOME: &str = "home";
/// So long somebody tries to remove a container. After that the next kernel does.
const PATIENCE: Duration = Duration::from_secs(600);
/// A `docker run` that was killed may have asked for a container that comes a moment later. So nobody counts as gone before this time, which
/// begins when `docker run` has ended.
const LATE: Duration = Duration::from_secs(2);
const PAUSE: Duration = Duration::from_millis(10);
/// With this code `docker run` says that Docker itself has failed.
const OF_DOCKER: i32 = 125;
/// The words of one command are never longer.
const WORDS: u64 = 4 << 20;

/// What a later kernel needs to find a container. That one may be another version of this program, so a member that it does not know does not
/// make the record worthless, and a new one needs a `default`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Record {
    name: String,
    /// The ID of the home, which is the label of the container.
    home: String,
    client: Client,
    /// Where the record was written. In a copy of the folder of the kernel it lies somewhere else.
    #[serde(default)]
    folder: Option<PathBuf>,
}

impl Record {
    /// Nothing when it was never whole: then nothing was started for it. One that is whole and has another form, or is longer than any of this
    /// version, is an error.
    fn of(text: &[u8]) -> Result<Option<Self>> {
        let is_long = text.len() as u64 > WORDS;
        match serde_json::from_slice(text) {
            Ok(record) if !is_long => Ok(Some(record)),
            Err(error) if !is_long && !error.is_data() => Ok(None),
            _ => Err(unavailable(
                "the record of the container is from another version of the kernel",
            )),
        }
    }

    /// The folder of the kernel was copied while a container ran, and this record lies in the copy: in `folder`. The container belongs to the first
    /// one, whose record is still there. A folder that was moved has left no record behind. It can have left a link, and one folder can have two
    /// names: then both places are this very one. An error says that nobody can tell.
    fn is_a_copy(&self, folder: &Path) -> std::io::Result<bool> {
        let Some(first) = &self.folder else {
            return Ok(false);
        };
        match fs::metadata(first) {
            Ok(there) if number(&there) == number(&fs::metadata(folder)?) => Ok(false),
            Ok(_) => first.join(RECORD).try_exists(),
            Err(error) if is_missing(&error) => Ok(false),
            Err(error) => Err(error),
        }
    }
}

/// There is no such file. Every other error leaves open what is there.
fn is_missing(error: &std::io::Error) -> bool {
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// One command for a container, as somebody has said yes to it.
#[derive(Debug, Clone, Copy)]
pub struct Asked<'a> {
    pub place: &'a PlaceContainer,
    pub argv: &'a [String],
    /// Where it starts, below the project.
    pub folder: &'a str,
    /// The ID of the home (`container::LABEL`).
    pub home: &'a str,
    /// The real folder of the project.
    pub project: &'a Path,
    /// Where the records are: a private folder of the kernel.
    pub records: &'a Path,
    /// So long somebody waits after the end until the container is gone. The holder itself goes on after that.
    pub patience: Duration,
}

/// A command in a container that nothing refuses any more. Nothing was started and nothing written down.
#[derive(Debug)]
pub struct PreparedContainer {
    plan: Plan,
    words: Vec<String>,
    record: Record,
    records: PathBuf,
    holder: PathBuf,
    patience: Duration,
}

fn failed(what: &'static str) -> impl Fn(std::io::Error) -> TrustError {
    move |error| io_error(Code::SandboxUnavailable, what, &error)
}

fn private_folder(path: &Path) -> std::io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}

impl PreparedContainer {
    /// `holder` is the program that calls `hold` after `WORD`: the kernel itself.
    pub(super) fn new(plan: Plan, asked: &Asked<'_>, holder: &Path, stop: &Stop) -> Result<Self> {
        let random: [u8; 16] = rand::random();
        let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        let name = format!("{PREFIX}{hex}");
        let mounts = container::mounts(&plan, asked.project)?;
        let words = container::words(&Container {
            place: asked.place,
            argv: asked.argv,
            folder: asked.folder,
            name: &name,
            home: asked.home,
            user: &user()?,
            project: asked.project,
            mounts: &mounts,
            limits: &plan.limits,
        })?;
        let client = Client::of(asked.place, asked.project)?;
        // An empty folder for the questions before there is a record.
        let home = tempfile::Builder::new()
            .prefix("ask-")
            .tempdir_in(made(asked.records)?)
            .map_err(failed("the folder of the containers cannot be used"))?;
        // A stop that is there already leaves only the look: Docker is not asked, and nothing starts.
        if !stop.is_set() {
            client.check(home.path(), &asked.place.image, stop)?;
        }
        Ok(Self {
            plan,
            words,
            record: Record {
                name,
                home: asked.home.to_owned(),
                client,
                folder: None,
            },
            records: asked.records.to_path_buf(),
            holder: holder.to_path_buf(),
            patience: asked.patience,
        })
    }

    /// Writes down the name, also through a loss of power. From here on the start of a kernel removes a container with that name.
    pub fn write_down(mut self) -> Result<Written> {
        let folder = self.records.join(&self.record.name);
        let failed = failed("the record of the container cannot be written");
        private_folder(&folder.join(HOME)).map_err(&failed)?;
        self.record.folder = Some(folder.canonicalize().map_err(&failed)?);
        let text = serde_json::to_vec(&self.record).map_err(|error| failed(error.into()))?;
        let kept = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(folder.join(RECORD))
            .and_then(|mut file| {
                file.write_all(&text)?;
                file.sync_all()
            })
            .and_then(|()| File::open(&folder)?.sync_all())
            .and_then(|()| File::open(&self.records)?.sync_all());
        if let Err(error) = kept {
            // Nothing was started, so nothing has to be found later.
            // intentionally ignored: the error of the record is the one that counts, and a sweep takes the rest.
            let _ = fs::remove_dir_all(&folder);
            return Err(failed(error));
        }
        Ok(Written { of: self, folder })
    }
}

fn made(records: &Path) -> Result<&Path> {
    private_folder(records).map_err(failed("the folder of the containers cannot be made"))?;
    Ok(records)
}

/// The user of this kernel. A file that a command makes in the project then belongs to the person, as with every other command.
fn user() -> Result<String> {
    let (user, group) = (nix::unistd::geteuid(), nix::unistd::getegid());
    if user.is_root() {
        return Err(unavailable("a kernel of root starts no container"));
    }
    Ok(format!("{user}:{group}"))
}

/// A container that has a record and does not run yet.
#[derive(Debug)]
pub struct Written {
    of: PreparedContainer,
    folder: PathBuf,
}

impl Written {
    /// Starts the holder, which starts the container.
    pub fn start(self) -> Result<Running> {
        let failed = failed("the holder of the container does not start");
        let mut command = Command::new(&self.of.holder);
        only_streams(&mut command);
        let mut child = command
            .arg(WORD)
            .arg(&self.folder)
            .env_clear()
            .current_dir("/")
            // A signal to the group of the kernel is not for the holder.
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(&failed)?;
        let captured = Arc::new(Captured::up_to(self.of.plan.limits.output_bytes));
        if let Some(stream) = child.stdout.take() {
            captured.read(0, stream);
        }
        if let Some(stream) = child.stderr.take() {
            captured.read(1, stream);
        }
        let mut running = Running {
            life: child.stdin.take(),
            child,
            captured,
            plan: self.of.plan,
            record: self.of.record,
            patience: self.of.patience,
            folder: self.folder,
            begin: Instant::now(),
        };
        let mut words = serde_json::to_vec(&self.of.words).map_err(|error| failed(error.into()))?;
        words.push(b'\n');
        // A holder that has ended already is found by `wait`, which also looks after the container.
        // intentionally ignored: see above.
        let _ = running.life.as_mut().map(|life| life.write_all(&words));
        Ok(running)
    }
}

/// A container that runs, or is about to. Dropped, it is ended.
#[derive(Debug)]
pub struct Running {
    /// The holder reads its end as the end of this kernel.
    life: Option<ChildStdin>,
    child: Child,
    captured: Arc<Captured>,
    plan: Plan,
    record: Record,
    patience: Duration,
    folder: PathBuf,
    begin: Instant,
}

impl Running {
    /// Waits for the end of the command, for a stop, for its time or for too much output. It returns when the container is gone, or with an
    /// error that says that nobody knows. `is_stopped` is asked again and again.
    pub fn wait(mut self, is_stopped: impl FnMut() -> bool) -> Result<Outcome> {
        let wall = self.plan.limits.wall;
        let (status, why) = watch(&mut self.child, &self.captured, wall, is_stopped);
        let gone = self.end();
        // Also after an error: the command may have done something before it.
        let aside = self.plan.kept.put_aside();
        let not_begun = gone?;
        aside?;
        if let Some(reason) = not_begun {
            return Ok(Outcome {
                end: why.unwrap_or(End::Exited(OF_DOCKER)),
                stdout: Vec::new(),
                stderr: format!("The command has not begun in a container: {reason}").into_bytes(),
                left_behind: 0,
                has_begun: false,
                duration: self.begin.elapsed(),
            });
        }
        let code = status.map(|status| status.code().map(End::Exited));
        if code == Some(None) {
            return Err(teardown(
                "the holder of the container ended, so the command was stopped",
            ));
        }
        let [stdout, stderr] = self.captured.finish();
        let over = self.captured.is_over().then_some(End::OutputLimit);
        Ok(Outcome {
            end: why.or(over).or(code.flatten()).unwrap_or(End::Deadline),
            stdout,
            stderr,
            left_behind: 0,
            has_begun: true,
            duration: self.begin.elapsed(),
        })
    }

    /// Lets the holder clean up and waits for it. When it was killed, this does its work. The answer is the reason when the holder has started
    /// nothing.
    fn end(&mut self) -> Result<Option<String>> {
        drop(self.life.take());
        let deadline = Instant::now() + self.patience;
        while matches!(self.child.try_wait(), Ok(None)) {
            if Instant::now() >= deadline {
                return Err(self.unknown());
            }
            thread::sleep(PAUSE);
        }
        if matches!(self.folder.try_exists(), Ok(false)) {
            return Ok(None);
        }
        // The holder is gone, so nobody else works with the record, and this kernel knows what is in it.
        let work = Work {
            record: self.record.clone(),
            folder: self.folder.clone(),
            _held: None,
        };
        if let Ok(reason) = fs::read_to_string(self.folder.join(NOT_BEGUN)) {
            work.forget();
            return Ok(Some(reason));
        }
        if work.clear(LATE, self.patience) {
            return Ok(None);
        }
        // The error says that somebody goes on, and nobody else is there for it.
        thread::spawn(move || work.clear(LATE, PATIENCE));
        Err(self.unknown())
    }

    fn unknown(&self) -> TrustError {
        teardown(&format!(
            "nobody knows whether the container {} has ended, because Docker does not answer; it is removed when Docker does within ten minutes, or at the next start of the kernel",
            self.record.name
        ))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // The holder does the rest, also when nobody waits for it.
        drop(self.life.take());
    }
}

/// A record that this process alone works with.
struct Work {
    record: Record,
    folder: PathBuf,
    _held: Option<Flock<File>>,
}

impl Work {
    /// Waits until nobody else holds the record. Nothing when it is gone by then, or was never whole: then nothing was started for it. One that
    /// is whole and has another form is an error, and so is one that cannot be read, because a container may belong to it.
    fn take(folder: &Path) -> Result<Option<Self>> {
        let unread = failed("the record of the container cannot be read");
        let file = match File::open(folder.join(RECORD)) {
            Ok(file) => file,
            Err(error) if is_missing(&error) => return Ok(None),
            Err(error) => return Err(unread(error)),
        };
        let held = Flock::lock(file, FlockArg::LockExclusive).map_err(|(_, error)| {
            failed("the record of the container cannot be held")(error.into())
        })?;
        let mut text = Vec::new();
        (&*held)
            .take(WORDS + 1)
            .read_to_end(&mut text)
            .map_err(&unread)?;
        if !folder.try_exists().map_err(unread)? {
            return Ok(None);
        }
        Ok(Record::of(&text)?.map(|record| Self {
            record,
            folder: folder.to_path_buf(),
            _held: Some(held),
        }))
    }

    /// There is no container, so there is nothing to find any more.
    fn forget(&self) {
        // intentionally ignored: a folder that stays is looked at by the next kernel, which finds nothing.
        let _ = fs::remove_dir_all(&self.folder);
    }

    /// The file that says that a `docker run` is there. It gets a copy of it, and the lock goes with the last copy.
    fn asks(&self) -> std::io::Result<File> {
        let mut file = OpenOptions::new();
        let file = file.write(true).create_new(true).mode(0o600);
        let file = file.open(self.folder.join(ASKS))?;
        file.lock()?;
        Ok(file)
    }

    /// Whether the `docker run` of this record still lives. Who cannot tell says yes.
    fn is_asked_for(&self) -> bool {
        match File::open(self.folder.join(ASKS)) {
            Ok(file) => file.try_lock_shared().is_err(),
            Err(error) => !is_missing(&error),
        }
    }

    /// Removes the container until it is not there any more, and then the record. `late` is the time in which it may still come after
    /// `docker run` has ended. False when Docker did not say so in time.
    fn clear(&self, late: Duration, patience: Duration) -> bool {
        let Record {
            name, home, client, ..
        } = &self.record;
        let empty = self.folder.join(HOME);
        let begin = Instant::now();
        let mut gone_since = None;
        let mut pause = Duration::from_millis(50);
        loop {
            match client.find(&empty, home, name) {
                Ok(None) if self.is_asked_for() => gone_since = None,
                Ok(None) => {
                    let since = *gone_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= late {
                        self.forget();
                        return true;
                    }
                }
                Ok(Some(id)) => {
                    gone_since = None;
                    // intentionally ignored: the next look says whether it is gone.
                    let _ = client.remove(&empty, &id);
                }
                Err(_) => {
                    gone_since = None;
                    pause = (pause * 2).min(Duration::from_secs(5));
                }
            }
            if begin.elapsed() >= patience {
                return false;
            }
            thread::sleep(pause);
        }
    }
}

/// The work of the holder, in its own process. Its output is the one of `docker run`, and so is its code. Every code can be the one of a
/// command, so a failure of the holder itself has none: it ends by a signal, and the kernel looks after the rest.
#[must_use]
pub fn hold(folder: &Path) -> i32 {
    held(folder).unwrap_or_else(|_| {
        // intentionally ignored: nobody can refuse this signal.
        let _ = raise(Signal::SIGKILL);
        OF_DOCKER
    })
}

fn held(folder: &Path) -> Result<i32> {
    let Some(work) = Work::take(folder)? else {
        return Err(unavailable("the container has no record"));
    };
    let mut from_kernel = BufReader::new(std::io::stdin());
    let mut line = Vec::new();
    let read = (&mut from_kernel).take(WORDS).read_until(b'\n', &mut line);
    let words: Vec<String> = match read {
        Ok(_) if line.ends_with(b"\n") => serde_json::from_slice(&line).unwrap_or_default(),
        // The kernel was gone before it had said what to start.
        _ => Vec::new(),
    };
    if words.is_empty() {
        work.forget();
        return Err(unavailable("the kernel has not said what to start"));
    }
    let is_over = Arc::new(AtomicBool::new(false));
    let seen = Arc::clone(&is_over);
    thread::spawn(move || {
        // Nothing more comes. The end is the word, and an error is an end too.
        // intentionally ignored: see above.
        let _ = std::io::copy(&mut from_kernel, &mut std::io::sink());
        seen.store(true, Ordering::SeqCst);
    });
    let home = work.folder.join(HOME);
    let started = work.asks().and_then(|asks| {
        let mut command = work.record.client.command(&home, Some(asks.as_raw_fd()));
        let command = command.args(&words);
        command
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
    });
    let mut child = match started {
        Ok(child) => child,
        Err(error) => {
            let error = failed("the program of Docker does not start")(error);
            // intentionally ignored: without this file the kernel says that nobody knows, and looks for a container.
            let _ = fs::write(work.folder.join(NOT_BEGUN), error.message());
            return Err(error);
        }
    };
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if !is_over.load(Ordering::SeqCst) => thread::sleep(PAUSE),
            _ => break None,
        }
    };
    if status.is_none() {
        // First the program that could still ask for the container, then the container.
        // intentionally ignored: it may have ended just now.
        let _ = child.kill();
        // intentionally ignored: what counts is whether the container is there.
        let _ = child.wait();
    }
    // It has ended, so it asks for nothing any more, also when a program that it has started still has the file.
    // intentionally ignored: a file that stays is looked at once more.
    let _ = fs::remove_file(work.folder.join(ASKS));
    let code = status.and_then(|status| status.code());
    // A `docker run` that has ended with the code of the command has made its container before. With its own code it may have lost the
    // daemon in between.
    let is_sure = code.is_some_and(|code| code != OF_DOCKER);
    work.clear(if is_sure { Duration::ZERO } else { LATE }, PATIENCE);
    if status.is_some() && code.is_none() {
        // Somebody has killed it, so the container was removed in the middle of its work.
        return Err(unavailable("the program of Docker was killed"));
    }
    Ok(code.unwrap_or(OF_DOCKER))
}

/// Removes what a kernel before this one has left. It returns at once and works beside: Docker may not be there, and no start waits for it.
/// The records are read before this returns, so a container that is started later is not among them.
///
/// The answer has the names whose record this kernel cannot read, or cannot tell from a copy. Their containers may still be there, and only a
/// person can remove them.
#[must_use]
pub fn sweep(records: &Path) -> Vec<String> {
    let entries = fs::read_dir(records).into_iter().flatten().flatten();
    let left: Vec<PathBuf> = entries.map(|entry| entry.path()).collect();
    let is_unknown = |folder: &&PathBuf| match fs::read(folder.join(RECORD)) {
        Ok(text) => Record::of(&text).map_or(true, |record| {
            record.is_some_and(|record| record.is_a_copy(folder).is_err())
        }),
        Err(error) => !is_missing(&error),
    };
    let name = |folder: &PathBuf| Some(folder.file_name()?.to_string_lossy().into_owned());
    let unknown = left.iter().filter(is_unknown).filter_map(name).collect();
    for folder in left {
        thread::spawn(move || match Work::take(&folder) {
            // A holder that still works has the record. When this has it, the holder is gone, whether it was done or not.
            Ok(Some(work)) => match work.record.is_a_copy(&folder) {
                Ok(true) => work.forget(),
                Ok(false) => {
                    work.clear(LATE, PATIENCE);
                }
                // intentionally ignored: it may be the container of somebody else. The record stays, so the next start looks again.
                Err(_) => {}
            },
            // Without a whole record nothing was started.
            // intentionally ignored: an empty folder harms nobody.
            Ok(None) => drop(fs::remove_dir_all(&folder)),
            // intentionally ignored: the record stays, so the next start looks again.
            Err(_) => {}
        });
    }
    unknown
}
