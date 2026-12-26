//! The private folder of one run: its home, its temporary files, two files that show whether the sandbox holds, and the pipe
//! that tells the warden whether the kernel is still there.

use super::members;
use super::wall::unavailable;
use crate::error::{Code, Result, TrustError, io_error};
use nix::NixPath;
use nix::dir::Dir;
use nix::fcntl::{AT_FDCWD, AtFlags, OFlag, openat, renameat};
use nix::sys::stat::{FchmodatFlags, Mode, SFlag, fchmodat, fstatat};
use nix::unistd::{UnlinkatFlags, getuid, unlinkat};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::fd::AsFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// What the file inside says. The one outside says something else.
pub(super) const SIGN: &str = "inside";

const PREFIX: &str = "harness-box-";

/// Made first, and locked by the program that makes the folder as long as it lives. The system frees the lock also when it is killed. It goes
/// last too: with it the next kernel knows that a folder of which only a part is left is its to remove.
const MAKER: &str = "maker";
/// A program that has made this file and not locked it yet is not older than this.
const FIRST_STEP: Duration = Duration::from_secs(60);
/// What an older version left is taken only after this time.
const A_DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Removed with everything in it when it is dropped.
#[derive(Debug)]
pub struct PrivateFolder {
    top: PathBuf,
    inside: PathBuf,
    /// The warden removes it.
    is_left: AtomicBool,
    /// Which folder and which files these are. Another one with the same name later is not this one.
    marks: Marks,
    /// When the run began at the earliest. No process that is older belongs to it.
    since: members::Moment,
    /// Held by the one who looks after the run in place of its kernel. So no two do it, and nobody removes the folder while
    /// somebody else still looks: without its files a look proves nothing. The file says when the run began.
    held: Option<File>,
    /// The lock of the program that made the folder. Nobody else has one.
    _maker: Option<File>,
}

/// The number that the file system gives to a file, for the three that must stay as they were made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Marks {
    top: (u64, u64),
    canary: (u64, u64),
    member: (u64, u64),
}

impl Marks {
    fn of(top: &Path) -> std::io::Result<Self> {
        let of_file = |name: &str| {
            // Opened, because a file that nobody can read any more is as good as none.
            let meta = own_file(top, name)?.metadata()?;
            Ok::<_, std::io::Error>((meta.dev(), meta.ino()))
        };
        Ok(Self {
            top: number_of(top)?,
            canary: of_file("canary")?,
            member: of_file("member")?,
        })
    }
}

/// One of the files that a kernel has made beside the part of the run: an ordinary file of this user with one name. A link would
/// let somebody choose another file, and with it who may write it, and so who is taken for a program of the run.
fn own_file(top: &Path, name: &str) -> std::io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        // A pipe with this name must not keep anybody waiting.
        .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
        .open(top.join(name))?;
    let meta = file.metadata()?;
    if meta.is_file() && meta.nlink() == 1 && meta.uid() == getuid().as_raw() {
        Ok(file)
    } else {
        Err(std::io::ErrorKind::InvalidData.into())
    }
}

fn number_of(place: &Path) -> std::io::Result<(u64, u64)> {
    fs::symlink_metadata(place).map(|meta| (meta.dev(), meta.ino()))
}

fn failed(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SandboxUnavailable,
        "the folder of the sandbox cannot be made",
        error,
    )
}

/// A folder with the name of one of a run, that nobody but this user can change.
fn is_private(top: &Path) -> bool {
    let is_named = top
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(PREFIX));
    let is_real = top.canonicalize().is_ok_and(|real| real == top);
    let is_only_ours = fs::symlink_metadata(top).is_ok_and(|meta| {
        meta.is_dir() && meta.uid() == getuid().as_raw() && meta.mode() & 0o022 == 0
    });
    is_named && is_real && is_only_ours
}

/// How long ago somebody last changed it.
fn age(meta: std::io::Result<fs::Metadata>) -> Option<Duration> {
    meta.ok()?.modified().ok()?.elapsed().ok()
}

/// The lock of a program that was killed, taken over by whoever asks. Nothing while that program lives, and nothing when the folder does
/// not say who made it: then it is from an older version, or from somebody else.
pub(super) fn lock_of_killed(top: &Path) -> Option<File> {
    if !is_private(top) {
        return None;
    }
    let maker = own_file(top, MAKER).ok()?;
    let is_old = age(maker.metadata())? >= FIRST_STEP;
    (is_old && maker.try_lock().is_ok()).then_some(maker)
}

/// Removes a folder in which nothing was ever started, or from which somebody has begun to take things away. True when that is so. The pipe is
/// made before the first program, and it goes among the first. An older version took `member` away first, after its last look, and the pipe at
/// some time after that. Somebody can still look after the run, so the folder has to be free too, as far as it came to have the file for that.
pub(super) fn remove_unused(top: &Path, maker: &File) -> bool {
    let is_missing = |error: &std::io::Error| error.kind() == std::io::ErrorKind::NotFound;
    let is_gone = |name: &str| {
        let meta = fs::symlink_metadata(top.join(name));
        meta.is_err_and(|error| is_missing(&error))
    };
    let is_old = || age(maker.metadata()).is_some_and(|age| age >= A_DAY);
    if !(is_gone("life") || is_gone("member") && is_old()) {
        return false;
    }
    let held = own_file(top, "held");
    let is_free = match &held {
        Ok(file) => file.try_lock().is_ok(),
        Err(error) => is_missing(error),
    };
    if is_free {
        remove(top);
    }
    is_free
}

/// Removes a folder whose maker was killed before the first file in it, or after the last one. An empty folder says nothing of who made it,
/// and to remove it takes nothing from anybody.
pub(super) fn remove_empty(top: &Path) {
    let is_old = || age(fs::symlink_metadata(top)).is_some_and(|age| age >= FIRST_STEP);
    if is_private(top) && is_old() {
        // intentionally ignored: with something in it the folder stays, and the system says so here.
        let _ = fs::remove_dir(top);
    }
}

/// The locks of a folder. Who has them may remove it.
const LAST: [&str; 2] = ["held", MAKER];

/// The names in a folder of a run, in the order in which they are removed. Whoever removes it can be killed after each one, and the next
/// kernel must be able to go on. First `ready` and the pipe, because without them nobody looks for programs of this run any more. Then the file that says
/// who belongs to the run, before the one that keeps everybody else out: without `member` nobody looks like a program of the run, and without
/// `canary` everybody could. The two locks go last, and only when nothing else is left: without them no kernel comes for the folder again.
fn order(top: &Path) -> Vec<PathBuf> {
    const FIRST: [&str; 3] = ["ready", "life", "member"];
    let entries = fs::read_dir(top).into_iter().flatten().flatten();
    let others = entries
        .map(|entry| entry.path())
        .filter(|path| !FIRST.iter().chain(&LAST).any(|name| path.ends_with(name)));
    let named = |name: &str| top.join(name);
    FIRST
        .map(named)
        .into_iter()
        .chain(others)
        .chain(LAST.map(named))
        .filter(|path| fs::symlink_metadata(path).is_ok())
        .collect()
}

fn remove(top: &Path) {
    // intentionally ignored: what cannot be opened stays behind, and removing the rest goes on.
    let _ = open_folder(top);
    for path in order(top) {
        let is_lock = LAST.iter().any(|name| path.ends_with(name));
        if is_lock && holds_more(top) {
            return;
        }
        remove_one(&path);
    }
    // intentionally ignored: an empty folder that stays goes with a later kernel.
    let _ = fs::remove_dir(top);
}

/// True when something beside the locks is there, or when nobody can say so.
fn holds_more(top: &Path) -> bool {
    let is_lock = |entry: fs::DirEntry| LAST.iter().any(|name| entry.path().ends_with(name));
    fs::read_dir(top).map_or(true, |mut entries| {
        !entries.all(|entry| entry.is_ok_and(is_lock))
    })
}

fn remove_one(path: &Path) {
    let is_folder = fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir());
    if is_folder {
        remove_tree(path);
    } else {
        // intentionally ignored: what cannot be removed keeps its folder there, and every later kernel tries it again.
        let _ = fs::remove_file(path);
    }
}

/// Removes a folder in which a command has worked, however deep it is and however long its names are. A command can put folders into each other
/// until no path reaches the last one, and until a function that calls itself for each of them has no stack left, which ends the whole kernel.
/// So every folder comes up to the top before anybody looks into it. Whoever goes on after a kill finds it there. Two names can fill a path
/// too, so nothing here goes by a path: each name is used in its open folder. A command can also take away its own rights to a folder, so each
/// one is opened. Links are not followed, and another disk that somebody has mounted in it is not emptied. What cannot be removed stays, and the
/// folder with it.
pub fn remove_tree(top: &Path) {
    if let Ok(open) = open_in(AT_FDCWD, top) {
        remove_inside(&open);
    }
    // intentionally ignored: with something in it the folder stays, and the caller looks for that.
    let _ = fs::remove_dir(top);
}

fn remove_inside(top: &File) {
    let disk = |folder: &File| folder.metadata().ok().map(|meta| meta.dev());
    let own = disk(top);
    let mut waiting: Vec<OsString> = Vec::new();
    let mut number = 0_u64;
    remove_files(top, |name| waiting.push(name.to_owned()));
    while let Some(name) = waiting.pop() {
        let folder = open_in(top, name.as_os_str()).ok();
        if let Some(folder) = folder.filter(|folder| disk(folder) == own) {
            remove_files(&folder, |inner| {
                let up = free_name(top, &mut number);
                // One that its owner may not change cannot be moved.
                let is_up = give_rights(&folder, inner)
                    .and_then(|()| renameat(&folder, inner, top, up.as_os_str()))
                    .is_ok();
                if is_up {
                    waiting.push(up);
                }
            });
        }
        // intentionally ignored: with something in it the folder stays.
        let _ = unlinkat(top, name.as_os_str(), UnlinkatFlags::RemoveDir);
    }
}

/// Removes what is no folder, and gives the name of each folder to `each`.
fn remove_files(folder: &File, mut each: impl FnMut(&OsStr)) {
    let Ok(own) = folder.try_clone() else { return };
    let Ok(mut listing) = Dir::from_fd(own.into()) else {
        return;
    };
    // After an error the system could give the same one for ever.
    for entry in listing.iter().map_while(nix::Result::ok) {
        let name = OsStr::from_bytes(entry.file_name().to_bytes());
        if name == "." || name == ".." {
            continue;
        }
        if is_folder(folder, name) {
            each(name);
        } else {
            // intentionally ignored: it stays, and its folder with it.
            let _ = unlinkat(folder, name, UnlinkatFlags::NoRemoveDir);
        }
    }
}

fn is_folder(folder: &File, name: &OsStr) -> bool {
    fstatat(folder, name, AtFlags::AT_SYMLINK_NOFOLLOW)
        .is_ok_and(|meta| SFlag::from_bits_truncate(meta.st_mode) & SFlag::S_IFMT == SFlag::S_IFDIR)
}

fn free_name(top: &File, number: &mut u64) -> OsString {
    loop {
        *number += 1;
        let name = OsString::from(format!("up-{number}"));
        if fstatat(top, name.as_os_str(), AtFlags::AT_SYMLINK_NOFOLLOW).is_err() {
            return name;
        }
    }
}

/// Opens a folder in an open folder, also when its owner has no rights to it.
fn open_in<Name: ?Sized + NixPath>(folder: impl AsFd + Copy, name: &Name) -> nix::Result<File> {
    // intentionally ignored: what cannot be opened says so in the next line.
    let _ = give_rights(folder, name);
    let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
    openat(folder, name, flags, Mode::empty()).map(File::from)
}

fn give_rights<Name: ?Sized + NixPath>(folder: impl AsFd, name: &Name) -> nix::Result<()> {
    fchmodat(folder, name, Mode::S_IRWXU, FchmodatFlags::NoFollowSymlink)
}

fn open_folder(folder: &Path) -> std::io::Result<()> {
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))
}

impl PrivateFolder {
    pub(super) fn new() -> Result<Self> {
        let since = members::now().ok_or_else(|| unavailable("the system has no clock"))?;
        let folder = tempfile::Builder::new()
            .prefix(PREFIX)
            // Without this others could look into it where the folder for temporary files is shared.
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|error| failed(&error))?;
        let top = folder
            .path()
            .canonicalize()
            .map_err(|error| failed(&error))?;
        let maker = File::create_new(top.join(MAKER)).map_err(|error| failed(&error))?;
        maker.try_lock().map_err(|error| failed(&error.into()))?;
        let inside = top.join("in");
        for name in ["in", "in/home", "in/tmp", "in/results"] {
            fs::create_dir(top.join(name)).map_err(|error| failed(&error))?;
        }
        for (place, text) in [
            (inside.join("sign"), SIGN),
            (inside.join("go"), ""),
            (top.join("canary"), "outside"),
            (top.join("member"), ""),
            (top.join("held"), &since.to_string()),
        ] {
            fs::write(place, text).map_err(|error| failed(&error))?;
        }
        let marks = Marks::of(&top).map_err(|error| failed(&error))?;
        // From here on `drop` removes it, or the warden does.
        drop(folder.keep());
        Ok(Self {
            top,
            inside,
            is_left: AtomicBool::new(false),
            marks,
            since,
            held: None,
            _maker: Some(maker),
        })
    }

    /// The folder that a kernel has made for a run, for the warden. The warden removes the folder, so it must be one: its name
    /// and its pipe say so, and nobody but this user can change it. Only one program at a time has it: while a warden works, the next
    /// kernel is refused here.
    pub(super) fn adopt(top: &Path) -> Result<Self> {
        let is_pipe = fs::symlink_metadata(top.join("life"))
            .is_ok_and(|meta| meta.file_type().is_fifo() && meta.uid() == getuid().as_raw());
        let wrong = || TrustError::new(Code::SandboxSpec, "this is no private folder of a run");
        if !(is_private(top) && is_pipe) {
            return Err(wrong());
        }
        let mut held = own_file(top, "held").map_err(|_| wrong())?;
        held.try_lock().map_err(|_| {
            TrustError::new(Code::SandboxSpec, "somebody else looks after this run")
        })?;
        // Whoever held it before may have removed the folder meanwhile. Then these files are not there.
        let marks = Marks::of(top).map_err(|_| wrong())?;
        let mut since = String::new();
        held.read_to_string(&mut since).map_err(|_| wrong())?;
        let since = since.parse().map_err(|_| wrong())?;
        Ok(Self {
            top: top.to_path_buf(),
            inside: top.join("in"),
            is_left: AtomicBool::new(false),
            marks,
            since,
            held: Some(held),
            _maker: None,
        })
    }

    /// The warden still works and removes the folder itself.
    pub(super) fn leave(&self) {
        self.is_left.store(true, Ordering::SeqCst);
    }

    /// True while the folder and the two files that say who belongs to the run are the ones that were made for it, and can be
    /// read. Without them the system gives the same answer about everybody, so nobody may be judged by them.
    pub(super) fn is_whole(&self) -> bool {
        Marks::of(&self.top).is_ok_and(|now| now == self.marks)
    }

    /// When somebody last moved the folder, or made or removed a name in it.
    #[cfg(target_os = "macos")]
    pub(super) fn changed(&self) -> Option<(i64, i64)> {
        let meta = fs::symlink_metadata(&self.top).ok()?;
        Some((meta.ctime(), meta.ctime_nsec()))
    }

    pub(super) fn since(&self) -> members::Moment {
        self.since
    }

    /// The same folder, as if it had been made at this moment.
    #[cfg(test)]
    pub(super) fn made_at(&mut self, moment: members::Moment) {
        self.since = moment;
    }

    /// The whole folder. Only its part `inside` can be reached by the run.
    pub(super) fn top(&self) -> &Path {
        &self.top
    }

    /// The part that the run can read and write.
    #[must_use]
    pub fn inside(&self) -> &Path {
        &self.inside
    }

    /// The list of users for a program that asks who it runs for (`Courier::lay`).
    pub(super) fn users(&self) -> PathBuf {
        self.top.join("users")
    }

    pub(super) fn home(&self) -> PathBuf {
        self.inside.join("home")
    }

    pub(super) fn temporary(&self) -> PathBuf {
        self.inside.join("tmp")
    }

    /// For what build tools make, when the run has no other place for it.
    pub(super) fn results(&self) -> PathBuf {
        self.inside.join("results")
    }

    /// A file that every program of the run can reach.
    pub(super) fn sign(&self) -> PathBuf {
        self.inside.join("sign")
    }

    /// A file next to it that no program of the run can reach.
    pub(super) fn canary(&self) -> PathBuf {
        self.top.join("canary")
    }

    /// A file that the run may change and nobody else in a sandbox, so it says who belongs to the run. The run cannot remove,
    /// move or close it: a program without it would look like a stranger.
    pub(super) fn member(&self) -> PathBuf {
        self.top.join("member")
    }

    /// While this file is there, a program of the run may start. The warden takes it away before it looks for programs.
    pub(super) fn go(&self) -> PathBuf {
        self.inside.join("go")
    }

    /// The pipe whose only write end the kernel holds.
    pub(super) fn life(&self) -> PathBuf {
        self.top.join("life")
    }

    /// Made by the warden when it waits at its end of the pipe.
    pub(super) fn ready(&self) -> PathBuf {
        self.top.join("ready")
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        // Another folder with this name belongs to somebody else.
        let is_ours = number_of(&self.top).is_ok_and(|now| now == self.marks.top);
        if self.is_left.load(Ordering::SeqCst) || !is_ours {
            return;
        }
        // Whoever looks after the run in place of this program removes the folder when nobody looks any more.
        let held = self.held.take().or_else(|| {
            let file = own_file(&self.top, "held").ok()?;
            file.try_lock().is_ok().then_some(file)
        });
        if held.is_none() {
            return;
        }
        remove(&self.top);
        drop(held);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests;
