//! What only the system knows about a process: which sandbox it is in, when it began, and who is there. These calls change nothing.

use nix::unistd::{Pid, Uid};
use std::ffi::{CString, c_char, c_int, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

unsafe extern "C" {
    fn sandbox_check(pid: c_int, operation: *const c_char, filter: c_int, ...) -> c_int;
    fn proc_listpids(kind: u32, info: u32, buffer: *mut c_void, bytes: c_int) -> c_int;
    fn proc_pidinfo(
        pid: c_int,
        kind: c_int,
        argument: u64,
        buffer: *mut c_void,
        bytes: c_int,
    ) -> c_int;
}
/// `SANDBOX_FILTER_NONE` with `SANDBOX_CHECK_NO_REPORT`: about the process alone.
const QUIETLY: c_int = 0x4000_0000;
/// `SANDBOX_FILTER_PATH` with `SANDBOX_CHECK_NO_REPORT`: about one path, and without a line in the log of the system.
const PATH_QUIETLY: c_int = 1 | 0x4000_0000;
/// `PROC_UID_ONLY`.
const OF_USER: u32 = 4;
/// `PROC_PIDTBSDINFO`.
const FACTS: c_int = 3;
/// `struct proc_bsdinfo` as numbers of eight bytes. The last two are the seconds and the microseconds of its begin.
const FACTS_WORDS: usize = 17;

/// Whether a process is in a sandbox at all, whichever it is. No file is part of this question.
pub(super) fn is_in_a_sandbox(pid: Pid) -> Option<bool> {
    match unsafe { sandbox_check(pid.as_raw(), std::ptr::null(), QUIETLY) } {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// When a process began, in microseconds of the clock of the system. Nothing for one that has ended.
pub(super) fn began(pid: Pid) -> Option<super::Moment> {
    let mut facts = [0_u64; FACTS_WORDS];
    let bytes = c_int::try_from(size_of_val(&facts)).ok()?;
    let filled = unsafe { proc_pidinfo(pid.as_raw(), FACTS, 0, facts.as_mut_ptr().cast(), bytes) };
    let [.., seconds, micros] = facts;
    (filled == bytes && seconds > 0).then(|| seconds * 1_000_000 + micros)
}

/// Whether a process may write a file that exists. Nothing when the system has no answer, and `false` about everybody when
/// the file is not there.
pub(super) fn may_write(pid: Pid, path: &Path) -> Option<bool> {
    let path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let operation = c"file-write-data";
    match unsafe {
        sandbox_check(
            pid.as_raw(),
            operation.as_ptr(),
            PATH_QUIETLY,
            path.as_ptr(),
        )
    } {
        0 => Some(true),
        1 => Some(false),
        _ => None,
    }
}

/// All processes of a user, also those that have ended and were not collected yet. The system makes the list in one step:
/// no process can start or end while it does.
pub(super) fn processes_of(user: Uid) -> Option<Vec<Pid>> {
    const ONE: usize = size_of::<c_int>();
    let mut buffer: Vec<c_int> = vec![0; 4096];
    loop {
        let room = c_int::try_from(buffer.len() * ONE).ok()?;
        let filled =
            unsafe { proc_listpids(OF_USER, user.as_raw(), buffer.as_mut_ptr().cast(), room) };
        let count = usize::try_from(filled).ok()? / ONE;
        // This program is always in the list. A full buffer may have left somebody out.
        if count == 0 {
            return None;
        }
        if count < buffer.len() {
            buffer.truncate(count);
            return Some(buffer.into_iter().map(Pid::from_raw).collect());
        }
        buffer.resize(buffer.len() * 2, 0);
    }
}
