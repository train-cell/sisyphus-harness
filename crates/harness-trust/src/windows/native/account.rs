//! Who a program is: its account, how much Windows trusts it, and whether it is locked in.

use super::{Local, fault, taken};
use crate::error::Result;
use crate::windows::pipe::Who;
use std::ffi::c_void;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsTokenRestricted, PSID,
    SID_AND_ATTRIBUTES, TOKEN_INFORMATION_CLASS, TOKEN_QUERY, TokenIntegrityLevel,
    TokenIsAppContainer, TokenUser,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// This program itself.
pub(super) fn ours() -> Result<Who> {
    // SAFETY: the call has no conditions. What it gives is no real handle and needs no closing.
    let process = unsafe { GetCurrentProcess() };
    read(&token_of(process)?)
}

/// A program by its number.
pub(super) fn of_process(number: u32) -> Result<Who> {
    // SAFETY: the call takes numbers only.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, number) };
    let process = taken(process, "the program at the other end cannot be looked at")?;
    read(&token_of(process.as_raw_handle())?)
}

fn token_of(process: HANDLE) -> Result<OwnedHandle> {
    let mut token = null_mut();
    // SAFETY: `process` is open while the call runs, and `token` is a place for one handle.
    let is_open = unsafe { OpenProcessToken(process, TOKEN_QUERY, &raw mut token) };
    if is_open == 0 {
        return Err(fault("the account of a program cannot be read"));
    }
    taken(token, "the account of a program cannot be read")
}

/// What stands in a token.
pub(super) fn read(token: &OwnedHandle) -> Result<Who> {
    let user = information(token, TokenUser)?;
    let label = information(token, TokenIntegrityLevel)?;
    let contained = information(token, TokenIsAppContainer)?;
    // SAFETY: the token is open.
    let is_restricted = unsafe { IsTokenRestricted(token.as_raw_handle()) } != 0;
    Ok(Who {
        sid: text_of(sid_in(&user)?)?,
        is_contained: is_restricted || contained.first().is_none_or(|word| *word as u32 != 0),
        trust: trust_of(sid_in(&label)?)?,
        is_remote: false,
    })
}

/// One answer about a token, in memory that is aligned for every structure in it.
fn information(token: &OwnedHandle, class: TOKEN_INFORMATION_CLASS) -> Result<Vec<u64>> {
    let what = "the account of a program cannot be read";
    let mut length = 0;
    // SAFETY: without a place for the answer the call writes only its length.
    unsafe { GetTokenInformation(token.as_raw_handle(), class, null_mut(), 0, &raw mut length) };
    if length == 0 {
        return Err(fault(what));
    }
    let mut answer = vec![0_u64; (length as usize).div_ceil(8)];
    // SAFETY: `answer` has at least `length` bytes and lives longer than the call.
    let is_read = unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
            answer.as_mut_ptr().cast(),
            length,
            &raw mut length,
        )
    };
    if is_read == 0 {
        return Err(fault(what));
    }
    Ok(answer)
}

/// The account in an answer. `TOKEN_USER` and `TOKEN_MANDATORY_LABEL` have the same form: one account with its attributes.
fn sid_in(answer: &[u64]) -> Result<PSID> {
    if size_of_val(answer) < size_of::<SID_AND_ATTRIBUTES>() {
        return Err(fault("the account of a program cannot be read"));
    }
    // SAFETY: the answer is long enough, aligned for it, and Windows has written this structure at its beginning. The account in it
    // points into the same answer, which the caller holds.
    Ok(unsafe { (*answer.as_ptr().cast::<SID_AND_ATTRIBUTES>()).Sid })
}

pub(super) fn text_of(sid: PSID) -> Result<String> {
    let mut text = null_mut();
    // SAFETY: `sid` is a valid account in an answer that is still held, and `text` is a place for one pointer.
    if unsafe { ConvertSidToStringSidW(sid, &raw mut text) } == 0 {
        return Err(fault("the account of a program cannot be read"));
    }
    let _memory = Local(text.cast::<c_void>());
    // SAFETY: the call has written a text with a zero at its end, and `_memory` gives it back after this.
    let letters = unsafe {
        let mut length = 0;
        while *text.add(length) != 0 {
            length += 1;
        }
        std::slice::from_raw_parts(text, length)
    };
    Ok(String::from_utf16_lossy(letters))
}

/// The last number of the label says how much Windows trusts the program.
fn trust_of(label: PSID) -> Result<u32> {
    // SAFETY: `label` is a valid account in an answer that is still held. The last number is there when there is one at all.
    unsafe {
        let count = *GetSidSubAuthorityCount(label);
        if count == 0 {
            return Err(fault("the account of a program cannot be read"));
        }
        Ok(*GetSidSubAuthority(label, u32::from(count) - 1))
    }
}
