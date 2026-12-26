//! The pipe between the kernel and its clients. Both sides look whom they have met before either says a word that matters.
//!
//! A pipe that is opened like this does one thing after the other: who waits for an answer on it cannot write in the meantime. The kernel
//! needs one connection for questions and one for news, or overlapped calls, when it comes to Windows.

use super::{Local, account, done, fault, taken, wide};
use crate::error::{Code, Result, TrustError, io_error};
use crate::windows::names::Place;
use crate::windows::pipe::{Account, check, check_guest, check_owner, name_of, rules_of};
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::process::abort;
use std::ptr::null_mut;
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    ERROR_NO_DATA, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_LOCAL, GetLastError,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_KERNEL_OBJECT,
};
use windows_sys::Win32::Security::{
    OWNER_SECURITY_INFORMATION, RevertToSelf, SECURITY_ATTRIBUTES, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientComputerNameW,
    GetNamedPipeServerProcessId, ImpersonateNamedPipeClient, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{GetCurrentThread, OpenThreadToken};

const ROOM: u32 = 64 * 1024;
const PAUSE: Duration = Duration::from_millis(20);
/// The first byte of a client. Windows names a client only after something has been read from it.
const HELLO: u8 = b'?';

/// The name of the kernel's pipe, held for as long as this lives.
pub struct Listener {
    name: Vec<u16>,
    account: Account,
    /// How much Windows trusts this program.
    trust: u32,
    rules: Local,
    next: OwnedHandle,
}

impl Listener {
    /// Takes the name for this home. Somebody else can have it already; then nobody listens.
    pub fn open(home: &Place) -> Result<Self> {
        let ours = account::ours()?;
        let account = Account::new(&ours.sid)?;
        let name = wide(&name_of(&account, home));
        let text = wide(&rules_of(&account));
        let mut rules = null_mut();
        // SAFETY: the text ends with a zero and lives longer than the call, and `rules` is a place for one pointer.
        let is_read = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                SDDL_REVISION_1,
                &raw mut rules,
                null_mut(),
            )
        };
        if is_read == 0 {
            return Err(fault("the rules of the pipe cannot be made"));
        }
        let rules = Local(rules);
        let next = end_of(&name, &rules, true)?;
        Ok(Self {
            name,
            account,
            trust: ours.trust,
            rules,
            next,
        })
    }

    /// Waits for a client. The name stays taken all the time: the next end is there before this one is given away.
    pub fn accept(&mut self) -> Result<Guest> {
        loop {
            // SAFETY: the pipe is open, and without an overlapped structure the call waits.
            let is_new = unsafe { ConnectNamedPipe(self.next.as_raw_handle(), null_mut()) } != 0;
            let state = if is_new {
                ERROR_PIPE_CONNECTED
            } else {
                // SAFETY: the call has no conditions.
                unsafe { GetLastError() }
            };
            let is_met = match state {
                // A client that was faster than us is one too.
                ERROR_PIPE_CONNECTED => true,
                // It has gone again already. This end would say so for ever, so nobody else could come in.
                ERROR_NO_DATA => false,
                _ => return Err(fault("no client can be met")),
            };
            let next = end_of(&self.name, &self.rules, false)?;
            let pipe = File::from(std::mem::replace(&mut self.next, next));
            if is_met {
                return Ok(Guest {
                    pipe,
                    account: self.account.clone(),
                    trust: self.trust,
                });
            }
        }
    }
}

/// One end of the pipe. The first one says that nobody else may have the name.
fn end_of(name: &[u16], rules: &Local, is_first: bool) -> Result<OwnedHandle> {
    let attributes = SECURITY_ATTRIBUTES {
        nLength: u32::try_from(size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(u32::MAX),
        lpSecurityDescriptor: rules.0,
        bInheritHandle: 0,
    };
    let first = if is_first {
        FILE_FLAG_FIRST_PIPE_INSTANCE
    } else {
        0
    };
    // SAFETY: the name ends with a zero, the rules are held by the caller, and both live longer than the call.
    let pipe = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX | first,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            ROOM,
            ROOM,
            0,
            &raw const attributes,
        )
    };
    taken(pipe, "the name of the kernel is taken already")
}

/// Somebody who has come, and whom nobody knows yet. It can wait for ever before it says who it is, so each one gets a thread of its own.
pub struct Guest {
    pipe: File,
    account: Account,
    trust: u32,
}

impl Guest {
    /// Looks who it is. Only a usual program of the same person gets the connection, and only when it has no fewer rights than the kernel.
    pub fn check(mut self) -> Result<File> {
        let mut hello = [0];
        self.pipe
            .read_exact(&mut hello)
            .map_err(|error| io_error(Code::Denied, "a client went away", &error))?;
        if hello != [HELLO] {
            return Err(TrustError::new(
                Code::Denied,
                "a client does not say who it is",
            ));
        }
        check_guest(&self.account, self.trust, &who_is(&self.pipe)?)?;
        Ok(self.pipe)
    }
}

/// Becomes the client for the moment in which its account is opened, and no longer. The client has allowed only that it is looked at.
fn who_is(pipe: &File) -> Result<crate::windows::pipe::Who> {
    let mut token = null_mut();
    // SAFETY: the pipe is open and connected.
    if unsafe { ImpersonateNamedPipeClient(pipe.as_raw_handle()) } == 0 {
        return Err(fault("a client does not say who it is"));
    }
    // SAFETY: the handle of this thread needs no closing, and `token` is a place for one handle. The account of this program itself opens
    // it (`1`), because the one of the client may not.
    let is_open = unsafe { OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &raw mut token) };
    let refused = (is_open == 0).then(|| fault("a client does not say who it is"));
    // SAFETY: the call has no conditions. When it fails, this thread goes on as somebody else, and nothing it does is right any more.
    if unsafe { RevertToSelf() } == 0 {
        abort();
    }
    if let Some(refused) = refused {
        return Err(refused);
    }
    let mut who = account::read(&taken(token, "a client does not say who it is")?)?;
    who.is_remote = is_remote(pipe);
    Ok(who)
}

/// Whoever is not surely here is somewhere else.
fn is_remote(pipe: &File) -> bool {
    let mut name = [0_u16; 256];
    // SAFETY: the pipe is open, and `name` has 512 bytes.
    let is_named =
        unsafe { GetNamedPipeClientComputerNameW(pipe.as_raw_handle(), name.as_mut_ptr(), 512) }
            != 0;
    // SAFETY: the call has no conditions.
    is_named || unsafe { GetLastError() } != ERROR_PIPE_LOCAL
}

fn owner_of(pipe: &File) -> Result<String> {
    let (mut owner, mut memory) = (null_mut(), null_mut());
    // SAFETY: the pipe is open. What is not asked for is nothing, and the two others are places for one pointer. `owner` points into
    // `memory`, which is held until its text is read.
    let status = unsafe {
        GetSecurityInfo(
            pipe.as_raw_handle(),
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &raw mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &raw mut memory,
        )
    };
    done(status, "the owner of the pipe cannot be read")?;
    let _memory = Local(memory);
    account::text_of(owner)
}

/// Goes to the kernel of this home, and looks whether it is one of this person before it says anything.
pub fn connect(home: &Place, patience: Duration) -> Result<File> {
    let account = Account::new(&account::ours()?.sid)?;
    let name = name_of(&account, home);
    let until = Instant::now() + patience;
    let mut pipe = loop {
        // The other side may look who we are, and may do nothing in our name.
        let opened = OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(&name);
        match opened {
            Ok(pipe) => break pipe,
            Err(error) => {
                let is_busy = error.raw_os_error() == i32::try_from(ERROR_PIPE_BUSY).ok()
                    || error.kind() == ErrorKind::NotFound;
                if !is_busy || Instant::now() >= until {
                    return Err(io_error(Code::Denied, "the kernel does not answer", &error));
                }
                thread::sleep(PAUSE);
            }
        }
    };
    check_owner(&account, &owner_of(&pipe)?)?;
    let mut number = 0;
    // SAFETY: the pipe is open, and `number` is a place for one number.
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &raw mut number) } == 0 {
        return Err(fault("the kernel does not say who it is"));
    }
    check(&account, &account::of_process(number)?)?;
    pipe.write_all(&[HELLO])
        .map_err(|error| io_error(Code::Denied, "the kernel went away", &error))?;
    Ok(pipe)
}
