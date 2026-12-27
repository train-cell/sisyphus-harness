//! One after the other: whoever changes the rules of files waits until nobody else does.
//!
//! Windows gives out the whole list of a file and takes a whole one back, and it does the same with every file below a folder. Two runs
//! that change the same file at once would lose a rule of each other, or leave one behind that nobody ever takes away.

use super::{account, fault, taken, wide};
use crate::error::{Code, Result, TrustError};
use harness_protocol::brand::BUNDLE_ID;
use sha2::{Digest, Sha256};
use std::marker::PhantomData;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::ptr::null;
use windows_sys::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};

/// How long one waits for the others, in milliseconds. A large project takes a while.
const PATIENCE: u32 = 10 * 60 * 1000;

/// As long as it lives, no other run of this person changes a rule. It stays on its thread, because only that one can give it back.
pub(super) struct Turn {
    turn: OwnedHandle,
    _here: PhantomData<*const ()>,
}

impl Turn {
    /// Waits for every program of this person, also for one of another session or another home. Another person has a turn of their own.
    pub fn wait() -> Result<Self> {
        let person = Sha256::digest(format!("{BUNDLE_ID}\0{}", account::ours()?.sid));
        let person: String = person[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let name = wide(&format!(r"Global\rules-{person}"));
        // SAFETY: the name ends with a zero and lives longer than the call. Without attributes nobody inherits the handle.
        let turn = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
        let turn = taken(turn, "the turn of a run cannot be asked for")?;
        // SAFETY: the handle is open.
        match unsafe { WaitForSingleObject(turn.as_raw_handle(), PATIENCE) } {
            // Whoever had it before has died. Its note says what it has left behind.
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self {
                turn,
                _here: PhantomData,
            }),
            WAIT_TIMEOUT => Err(TrustError::new(
                Code::SandboxUnavailable,
                "another run changes the rules of files for too long",
            )),
            _ => Err(fault("the turn of a run cannot be waited for")),
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        // SAFETY: this thread has waited for it, and gives it back once.
        unsafe { ReleaseMutex(self.turn.as_raw_handle()) };
    }
}
