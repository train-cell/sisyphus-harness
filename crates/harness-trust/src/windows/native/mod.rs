//! The calls to Windows. **Nobody has run them yet**: here they are only compiled, and `windows.yml` is the first to run their tests.
//!
//! Nothing here decides what is allowed. That stands in `names`, `pipe` and `wall`, whose tests run on every system. What Windows refuses
//! ends in an error, and then nothing runs and nobody gets in.

#![allow(
    unsafe_code,
    reason = "Windows is called through its C interface; each place says why it is sound"
)]

mod account;
mod container;
mod disk;
mod job;
mod link;
mod run;
#[cfg(test)]
mod tests;

pub use link::{Guest, Listener, connect};
pub use run::Sandbox;

use crate::error::{Code, Result, TrustError, io_error};
use std::ffi::c_void;
use std::io;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE, LocalFree};

// The numbers in `pipe` and `wall` are those of Windows. A wrong one is no program.
const _: () = {
    use crate::windows::pipe::USUAL_TRUST;
    use crate::windows::wall::{ADMINISTRATOR, rights};
    use windows_sys::Win32::Storage::FileSystem as file;
    use windows_sys::Win32::System::SystemServices as trust;
    assert!(rights::READ == file::FILE_GENERIC_READ | file::FILE_GENERIC_EXECUTE);
    assert!(rights::FILL == rights::READ | file::FILE_GENERIC_WRITE);
    assert!(rights::ALL == file::FILE_ALL_ACCESS);
    assert!(rights::DELETE_CHILD == file::FILE_DELETE_CHILD);
    assert!(rights::DELETE == file::DELETE);
    assert!(rights::WRITE_DAC == file::WRITE_DAC && rights::WRITE_OWNER == file::WRITE_OWNER);
    assert!(USUAL_TRUST == trust::SECURITY_MANDATORY_MEDIUM_RID.cast_unsigned());
    assert!(ADMINISTRATOR == trust::SECURITY_MANDATORY_HIGH_RID.cast_unsigned());
};

/// A text for Windows, with the zero at its end.
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// The last fault of Windows as a refusal.
fn fault(what: &str) -> TrustError {
    io_error(Code::SandboxUnavailable, what, &io::Error::last_os_error())
}

/// The same for a call that gives its fault back as a number.
fn done(status: u32, what: &str) -> Result<()> {
    if status == 0 {
        return Ok(());
    }
    let error = io::Error::from_raw_os_error(i32::try_from(status).unwrap_or(i32::MAX));
    Err(io_error(Code::SandboxUnavailable, what, &error))
}

/// Takes over a handle that a call has just made. It is closed by itself.
fn taken(handle: HANDLE, what: &str) -> Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(fault(what));
    }
    // SAFETY: the caller has got this handle from a call that made it for them, it is valid, and nobody else closes it.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

/// Memory that Windows has made and that goes back to it with `LocalFree`.
struct Local(*mut c_void);

// SAFETY: it is a piece of memory of the whole program. Any thread may read it and give it back.
unsafe impl Send for Local {}

impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: the pointer came from a call whose memory is given back like this, and it is given back once. Nothing is allowed too.
        unsafe { LocalFree(self.0) };
    }
}
