//! One window per home: an exclusive lock on a file in the run folder of the home. It is free again when its window ends. A second start
//! asks the first one to show itself, with a file beside the lock, because it is told nothing about whose process that is.
use nix::errno::Errno;
use nix::fcntl::{Flock, FlockArg};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

pub struct Lock {
    _held: Flock<File>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LockError {
    AlreadyRunning,
    Io(String),
}

/// Makes a folder of the home that is not there yet, and the home itself, so that nobody else can look into it.
pub fn own_folder(folder: &Path) -> std::io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(folder)
}

/// Takes the lock of the home without waiting. A second window gets `AlreadyRunning` and must end.
pub fn take(app_home: &Path) -> Result<Lock, LockError> {
    let run = app_home.join("run");
    own_folder(&run).map_err(|error| LockError::Io(error.to_string()))?;
    let file = OpenOptions::new()
        .create(true)
        // The lock file is never cut short: it only holds the lock, and its contents are none of anybody's business.
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(run.join("desktop.lock"))
        .map_err(|error| LockError::Io(error.to_string()))?;
    match Flock::lock(file, FlockArg::LockExclusiveNonblock) {
        Ok(held) => Ok(Lock { _held: held }),
        Err((_, Errno::EWOULDBLOCK)) => Err(LockError::AlreadyRunning),
        Err((_, error)) => Err(LockError::Io(error.to_string())),
    }
}

fn wish_of(app_home: &Path) -> std::path::PathBuf {
    app_home.join("run").join("desktop.show")
}

/// The second start says that the person wants to see the window.
pub fn ask_to_show(app_home: &Path) -> std::io::Result<()> {
    File::create(wish_of(app_home)).map(|_| ())
}

/// Whether somebody has asked since the last look.
pub fn was_asked_to_show(app_home: &Path) -> bool {
    fs::remove_file(wish_of(app_home)).is_ok()
}
