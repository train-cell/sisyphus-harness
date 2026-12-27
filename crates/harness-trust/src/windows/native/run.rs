//! Starts a command in its container, watches it, and ends it with everything that it started.

use super::container::{Container, check_shut, clean};
use super::disk::ThisDisk;
use super::job::Job;
use super::{account, fault, wide};
use crate::error::{Code, Result, TrustError, io_error};
use crate::sandbox::spec::{End, Outcome, SandboxSpec, Stop};
use crate::windows::names::Place;
use crate::windows::wall::{Disk, Machine, Wall, may_run};
use std::ffi::c_void;
use std::fs;
use std::io::{PipeReader, Read, Write, pipe};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_FAILED, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::SECURITY_CAPABILITIES;
use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use windows_sys::Win32::System::Threading::{
    CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, InitializeProcThreadAttributeList,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_INFORMATION, STARTF_USESTDHANDLES,
    STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
};

/// How long one look at the command waits, in milliseconds.
const LOOK: u32 = 10;
/// The streams of a command that has ended are read so long at most. Another program of ours that began in the same moment can hold them.
const LAST_WORDS: Duration = Duration::from_secs(2);

/// The sandbox of a Windows computer. Untested: see `docs/guides/WINDOWS.md`.
#[derive(Debug)]
pub struct Sandbox {
    machine: Machine,
    /// The private folders of the runs, and the notes about what they have opened.
    own: PathBuf,
    is_screen_closed: bool,
}

impl Sandbox {
    /// `home` is the folder of the harness. What earlier runs have left behind is taken away first; when that fails, nothing runs.
    pub fn of_this_machine(home: &Path) -> Result<Self> {
        may_run(&account::ours()?)?;
        Self::new(home, true)
    }

    /// The same without the question who has started this program, and perhaps with an open screen. Only the tests may do that.
    pub(super) fn new(home: &Path, is_screen_closed: bool) -> Result<Self> {
        let closed = real(home)?;
        let person = std::env::home_dir().ok_or_else(|| {
            TrustError::new(
                Code::SandboxUnavailable,
                "the home of the person is not known",
            )
        })?;
        let programs = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"];
        let mut programs = programs
            .into_iter()
            .filter_map(std::env::var_os)
            .map(|folder| real(Path::new(&folder)))
            .collect::<Result<Vec<Place>>>()?;
        programs.dedup();
        let sandbox = Self {
            machine: Machine {
                system: system()?,
                programs,
                home: real(&person)?,
                closed: vec![closed],
            },
            own: home.join("runs"),
            is_screen_closed,
        };
        clean(&sandbox.notes())?;
        Ok(sandbox)
    }

    fn notes(&self) -> PathBuf {
        self.own.join("notes")
    }

    /// Runs a command to its end, or until its deadline, a limit or `stop`. No process of it is left then, and no rule for it.
    pub fn run(&self, spec: &SandboxSpec, stop: &Stop) -> Result<Outcome> {
        let unmade = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "the folder of a run cannot be made",
                &error,
            )
        };
        fs::create_dir_all(&self.own).map_err(unmade)?;
        let private = tempfile::Builder::new()
            .prefix("run-")
            .tempdir_in(&self.own)
            .map_err(unmade)?;
        let place = real(private.path())?;
        let wall = Wall::new(spec, &self.machine, &ThisDisk, &place)?;
        check_shut(&wall.shut)?;
        let mut container = Container::new(&self.notes())?;
        container.give(&wall.rules)?;
        let outcome = Job::new(&wall.job, self.is_screen_closed)
            .and_then(|job| watch(&wall, &container, &job, stop));
        let ended = container.end();
        let outcome = outcome?;
        ended.map(|()| outcome)
    }
}

fn real(path: &Path) -> Result<Place> {
    let text = path.to_str().ok_or_else(|| {
        TrustError::new(Code::SandboxUnavailable, "a folder cannot be read as text")
    })?;
    ThisDisk.real(&Place::new(text)?)?.ok_or_else(|| {
        TrustError::new(
            Code::SandboxUnavailable,
            "a folder of the system is not there",
        )
    })
}

fn system() -> Result<Place> {
    let mut name = [0_u16; 512];
    // SAFETY: `name` has 512 places.
    let length = unsafe { GetSystemWindowsDirectoryW(name.as_mut_ptr(), 512) } as usize;
    let text = name
        .get(..length)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| fault("the folder of Windows is not known"))?;
    real(Path::new(&String::from_utf16_lossy(text)))
}

/// What the command has written so far, both streams, and whether it was too much.
#[derive(Default)]
struct Heard {
    streams: [Vec<u8>; 2],
    is_too_much: bool,
}

/// Reads one stream until it ends. What goes over the limit is read and thrown away, so that the command does not wait for us.
fn listen(
    mut from: PipeReader,
    which: usize,
    heard: Arc<Mutex<Heard>>,
    limit: usize,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut piece = [0; 8192];
        while let Ok(length) = from.read(&mut piece) {
            if length == 0 {
                break;
            }
            let mut heard = heard.lock().unwrap_or_else(PoisonError::into_inner);
            let room = limit - heard.streams.iter().map(Vec::len).sum::<usize>().min(limit);
            heard.is_too_much |= length > room;
            heard.streams[which].extend_from_slice(&piece[..length.min(room)]);
        }
    })
}

fn watch(wall: &Wall, container: &Container, job: &Job, stop: &Stop) -> Result<Outcome> {
    let unmade = |error: std::io::Error| {
        io_error(
            Code::SandboxUnavailable,
            "the streams of the command cannot be made",
            &error,
        )
    };
    let (input, mut to_input) = pipe().map_err(unmade)?;
    let (from_output, output) = pipe().map_err(unmade)?;
    let (from_errors, errors) = pipe().map_err(unmade)?;
    let began = Instant::now();
    let streams = [
        OwnedHandle::from(input),
        OwnedHandle::from(output),
        OwnedHandle::from(errors),
    ];
    let process = start(wall, container, job, &streams)?;
    // Our copies go, so that the streams end with the command.
    drop(streams);
    let heard = Arc::new(Mutex::new(Heard::default()));
    let limit = wall.limits.output_bytes;
    let readers = [
        listen(from_output, 0, Arc::clone(&heard), limit),
        listen(from_errors, 1, Arc::clone(&heard), limit),
    ];
    let words = wall.input.clone();
    thread::spawn(move || {
        // intentionally ignored: a command need not read what it was given.
        let _ = to_input.write_all(&words);
    });

    let end = end_of(&process, wall, began, stop, &heard);
    let left_behind = match end {
        Ok(End::Exited(_)) => job.count(),
        _ => Ok(0),
    };
    // Before anything else is said, also an error: the rules of the files go only when nobody is left.
    job.end()?;
    let (end, left_behind) = (end?, left_behind? as usize);
    let until = Instant::now() + LAST_WORDS;
    while !readers.iter().all(JoinHandle::is_finished) && Instant::now() < until {
        thread::sleep(Duration::from_millis(u64::from(LOOK)));
    }
    let mut heard = heard.lock().unwrap_or_else(PoisonError::into_inner);
    let is_over = matches!(end, End::Exited(_)) && heard.is_too_much;
    let [stdout, stderr] = std::mem::take(&mut heard.streams);
    Ok(Outcome {
        end: if is_over { End::OutputLimit } else { end },
        stdout,
        stderr,
        left_behind,
        has_begun: true,
        duration: began.elapsed(),
    })
}

/// Waits until the command has ended or must end.
fn end_of(
    process: &OwnedHandle,
    wall: &Wall,
    began: Instant,
    stop: &Stop,
    heard: &Mutex<Heard>,
) -> Result<End> {
    loop {
        // SAFETY: the process is open.
        match unsafe { WaitForSingleObject(process.as_raw_handle(), LOOK) } {
            WAIT_OBJECT_0 => return code_of(process).map(End::Exited),
            WAIT_FAILED => return Err(fault("the command cannot be watched")),
            _ => {}
        }
        if stop.is_set() {
            return Ok(End::Stopped);
        }
        if began.elapsed() >= wall.limits.wall {
            return Ok(End::Deadline);
        }
        let heard = heard.lock().unwrap_or_else(PoisonError::into_inner);
        if heard.is_too_much {
            return Ok(End::OutputLimit);
        }
    }
}

fn code_of(process: &OwnedHandle) -> Result<i32> {
    let mut code = 0;
    // SAFETY: the process is open and has ended, and `code` is a place for one number.
    if unsafe { GetExitCodeProcess(process.as_raw_handle(), &raw mut code) } == 0 {
        return Err(fault("the end of the command cannot be read"));
    }
    Ok(code.cast_signed())
}

/// The three things that Windows is told beside the command line. They have to live until the process is there.
struct Attributes(Vec<u64>);

impl Attributes {
    fn new(count: u32) -> Result<Self> {
        let mut length = 0;
        // SAFETY: without a list the call writes only the length that one needs.
        unsafe { InitializeProcThreadAttributeList(null_mut(), count, 0, &raw mut length) };
        let mut list = Self(vec![0; length.div_ceil(8)]);
        // SAFETY: the list has at least `length` bytes, is aligned, and lives as long as `Self`.
        let is_made =
            unsafe { InitializeProcThreadAttributeList(list.list(), count, 0, &raw mut length) };
        if is_made == 0 {
            // `Drop` may not see a list that was never made.
            list.0.clear();
            return Err(fault("the command cannot be prepared"));
        }
        Ok(list)
    }

    fn list(&mut self) -> *mut c_void {
        self.0.as_mut_ptr().cast()
    }

    /// `value` has to live and stay in its place until the process is there.
    fn set<T>(&mut self, what: u32, value: &[T]) -> Result<()> {
        // SAFETY: the list was made for so many, and the caller keeps `value` as long as the list.
        let is_set = unsafe {
            UpdateProcThreadAttribute(
                self.list(),
                0,
                what as usize,
                value.as_ptr().cast(),
                size_of_val(value),
                null_mut(),
                null(),
            )
        };
        if is_set == 0 {
            return Err(fault("the command cannot be prepared"));
        }
        Ok(())
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        if !self.0.is_empty() {
            // SAFETY: the list was made, and it is given back once.
            unsafe { DeleteProcThreadAttributeList(self.list()) };
        }
    }
}

/// Starts the command. It is in its container and in its job from its first moment on, and gets the three streams and no other handle.
fn start(
    wall: &Wall,
    container: &Container,
    job: &Job,
    streams: &[OwnedHandle; 3],
) -> Result<OwnedHandle> {
    for stream in streams {
        // SAFETY: the stream is open. Only the list below decides who gets it.
        let is_set = unsafe {
            SetHandleInformation(
                stream.as_raw_handle(),
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            )
        };
        if is_set == 0 {
            return Err(fault("the streams of the command cannot be made"));
        }
    }
    let handles: [HANDLE; 3] = std::array::from_fn(|at| streams[at].as_raw_handle());
    let jobs: [HANDLE; 1] = [job.handle().as_raw_handle()];
    // No capability at all: no network, no libraries of the person, no other container.
    let capabilities = [SECURITY_CAPABILITIES {
        AppContainerSid: container.sid(),
        Capabilities: null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    }];
    let mut attributes = Attributes::new(3)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles)?;
    attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
    let mut info = STARTUPINFOEXW::default();
    info.StartupInfo.cb = u32::try_from(size_of::<STARTUPINFOEXW>()).unwrap_or(u32::MAX);
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    [
        info.StartupInfo.hStdInput,
        info.StartupInfo.hStdOutput,
        info.StartupInfo.hStdError,
    ] = handles;
    info.lpAttributeList = attributes.list();

    let program = wide(&wall.program.text());
    let mut line = wide(&wall.line);
    let folder = wide(&wall.folder.text());
    let variables = wall.environment_block();
    let mut made = PROCESS_INFORMATION::default();
    // SAFETY: every text ends with a zero, the list of variables with two, and the line is ours to write in, as the call may do. The
    // attributes and all that they point to live until the end of this function. The handles that the process gets are the three of the
    // list.
    let is_started = unsafe {
        CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            variables.as_ptr().cast(),
            folder.as_ptr(),
            &raw const info.StartupInfo,
            &raw mut made,
        )
    };
    if is_started == 0 {
        return Err(fault("the sandbox does not start"));
    }
    // SAFETY: both handles are new and ours alone. The one of the thread is not needed.
    let (process, _thread) = unsafe {
        (
            OwnedHandle::from_raw_handle(made.hProcess),
            OwnedHandle::from_raw_handle(made.hThread),
        )
    };
    Ok(process)
}
