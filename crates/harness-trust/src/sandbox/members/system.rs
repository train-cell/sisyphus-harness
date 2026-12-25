//! What only the system knows about a process: which sandbox it is in, when it began, and who is there. These calls change nothing.
//! And one call sends a signal to exactly the process that was asked about.

use super::Moment;
use nix::errno::Errno;
use nix::sys::signal::Signal;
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
    fn proc_pid_rusage(pid: c_int, kind: c_int, buffer: *mut c_void) -> c_int;
    fn proc_signal_with_audittoken(token: *mut u32, signal: c_int) -> c_int;
    safe fn mach_absolute_time() -> u64;
}
/// `SANDBOX_FILTER_NONE` with `SANDBOX_CHECK_NO_REPORT`: about the process alone.
const QUIETLY: c_int = 0x4000_0000;
/// `SANDBOX_FILTER_PATH` with `SANDBOX_CHECK_NO_REPORT`: about one path, and without a line in the log of the system.
const PATH_QUIETLY: c_int = 1 | 0x4000_0000;
/// `PROC_UID_ONLY`.
const OF_USER: u32 = 4;
/// `PROC_PIDUNIQIDENTIFIERINFO`, and its struct as numbers of eight bytes. The low half of the fifth is the version.
const IDENTITY: c_int = 17;
const IDENTITY_WORDS: usize = 7;
/// `PROC_PIDTBSDINFO`, and its struct as numbers of four bytes. The first two are the flags and the state.
const FACTS: c_int = 3;
const FACTS_WORDS: usize = 34;
/// `PROC_FLAG_INEXIT`: it is on its way out. `SZOMB`: it has ended, and its parent has not collected it.
const IN_EXIT: u32 = 4;
const ENDED: u32 = 5;
/// `RUSAGE_INFO_V0`, and its struct as numbers of eight bytes. The last two are the begin and the end.
const USAGE: c_int = 0;
const USAGE_WORDS: usize = 12;

/// Whether a process is in a sandbox at all, whichever it is. No file is part of this question.
pub(super) fn is_in_a_sandbox(pid: Pid) -> Option<bool> {
    match unsafe { sandbox_check(pid.as_raw(), std::ptr::null(), QUIETLY) } {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// This moment, on the clock by which `began` answers. Nobody can set it.
pub(super) fn now() -> Moment {
    mach_absolute_time()
}

/// When a process began. A new program in it changes nothing. Nothing for a process that was collected.
pub(super) fn began(pid: Pid) -> Option<Moment> {
    let mut facts = [0_u64; USAGE_WORDS];
    let result = unsafe { proc_pid_rusage(pid.as_raw(), USAGE, facts.as_mut_ptr().cast()) };
    let [.., begin, _] = facts;
    (result == 0 && begin > 0).then_some(begin)
}

/// The number that the system counts up for each new process and for each program that starts in one. So the same number later
/// means the same process with the same program, and not another one that got its process id.
pub(super) fn version(pid: Pid) -> Option<u32> {
    let mut facts = [0_u64; IDENTITY_WORDS];
    let bytes = c_int::try_from(size_of_val(&facts)).ok()?;
    let filled =
        unsafe { proc_pidinfo(pid.as_raw(), IDENTITY, 0, facts.as_mut_ptr().cast(), bytes) };
    let low = u32::try_from(facts[4] & u64::from(u32::MAX)).ok()?;
    (filled == bytes).then_some(low)
}

/// Whether a process is on its way out, has ended or is not there. Nothing brings such a one back.
pub(super) fn is_ending(pid: Pid) -> bool {
    let mut facts = [0_u32; FACTS_WORDS];
    let Ok(bytes) = c_int::try_from(size_of_val(&facts)) else {
        return false;
    };
    // The argument 1 asks about ended ones too.
    let filled = unsafe { proc_pidinfo(pid.as_raw(), FACTS, 1, facts.as_mut_ptr().cast(), bytes) };
    if filled == bytes {
        let [flags, state, ..] = facts;
        return flags & IN_EXIT != 0 || state == ENDED;
    }
    filled <= 0 && Errno::last() == Errno::ESRCH
}

/// Sends a signal to the process that had this version. When it has ended or runs another program, nobody gets it (`ESRCH`).
pub(super) fn signal(pid: Pid, version: u32, signal: Signal) -> nix::Result<()> {
    // An audit token names a process by its sixth and its last number. The system reads no other one here.
    let mut token = [0; 8];
    token[5] = pid.as_raw().cast_unsigned();
    token[7] = version;
    match unsafe { proc_signal_with_audittoken(token.as_mut_ptr(), signal as c_int) } {
        0 => Ok(()),
        error => Err(Errno::from_raw(error)),
    }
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
