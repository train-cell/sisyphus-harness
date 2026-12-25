//! One window per home: an exclusive lock on a file in the run folder of the home. It is free again when its window ends.
use nix::errno::Errno;
use nix::fcntl::{Flock, FlockArg};
use std::fs::{self, File, OpenOptions};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

pub struct Lock {
    _held: Flock<File>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LockError {
    AlreadyRunning,
    Io(String),
}

/// Takes the lock of the home without waiting. A second window gets `AlreadyRunning` and must end.
pub fn take(app_home: &Path) -> Result<Lock, LockError> {
    let run = app_home.join("run");
    fs::create_dir_all(&run).map_err(|error| LockError::Io(error.to_string()))?;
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
