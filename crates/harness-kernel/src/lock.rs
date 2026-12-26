//! The instance lock of an app home: one kernel per home, held for the whole life of the process (decision 0002).

use nix::errno::Errno;
use nix::fcntl::{Flock, FlockArg};
use std::fs::{File, OpenOptions};
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

/// The lock file in the run folder.
pub const LOCK_FILE: &str = "kernel.lock";

/// A held instance lock. Dropping it releases the lock.
#[derive(Debug)]
pub struct InstanceLock {
    _file: Flock<File>,
}

/// Either the lock is ours, or another instance holds it.
#[derive(Debug)]
pub enum LockOutcome {
    Acquired(InstanceLock),
    Held,
}

/// Takes the exclusive lock without waiting. The socket file is not touched here: a leftover socket is
/// removed only by the instance that holds the lock.
pub fn acquire(run_dir: &Path) -> io::Result<LockOutcome> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(run_dir.join(LOCK_FILE))?;
    match Flock::lock(file, FlockArg::LockExclusiveNonblock) {
        Ok(file) => Ok(LockOutcome::Acquired(InstanceLock { _file: file })),
        Err((_, Errno::EWOULDBLOCK)) => Ok(LockOutcome::Held),
        Err((_, errno)) => Err(io::Error::from_raw_os_error(errno as i32)),
    }
}

/// Whether a kernel works in the home with this run folder. It takes nothing and makes nothing.
#[must_use]
pub fn is_held(run_dir: &Path) -> bool {
    let Ok(file) = File::open(run_dir.join(LOCK_FILE)) else {
        return false;
    };
    matches!(
        Flock::lock(file, FlockArg::LockSharedNonblock),
        Err((_, Errno::EWOULDBLOCK))
    )
}
