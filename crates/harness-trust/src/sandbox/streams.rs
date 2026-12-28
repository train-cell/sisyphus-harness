//! A program of the harness gets its three streams and no other open file of the kernel. The sandbox judges a path when it is
//! opened, so a file that is open already is open for the command too. The kernel can have such files from the program that
//! started it. And macOS makes a pipe first and closes it for children in a second step, so a program that starts between the two
//! would get a pipe of another run: it could write into it, or keep that run waiting for its end.
//!
//! It also gets the usual answers to signals and the usual rights for new files, and not the ones of the kernel.
#![allow(
    unsafe_code,
    reason = "the standard library has no safe way to do something between the copy of a process and its program"
)]

use nix::libc::{
    EMFILE, F_GETFD, F_SETFD, FD_CLOEXEC, RLIMIT_NOFILE, SIG_DFL, c_int, fcntl, getrlimit, mode_t,
    rlimit, signal, umask,
};
use nix::sys::signal::SigSet;
use std::io::{Error, Result};
use std::os::fd::RawFd;
use std::os::unix::process::CommandExt;
use std::process::Command;

/// More open files than this are not looked through. The program does not start then.
const MOST: usize = 8192;
/// Input, output and errors.
const STREAMS: RawFd = 3;
/// Others may read a new file, as in a usual terminal. The kernel makes its own files for its user only, and a project full of
/// such files could not be read in a container or by a server.
const NEW_FILES: mode_t = 0o022;
/// No system here has a signal with a higher number.
const LAST_SIGNAL: c_int = 64;

/// The program that this command starts gets its three streams and nothing else that is open here.
pub fn only_streams(command: &mut Command) {
    only_streams_and(command, None);
}

/// The same, with one more file that the program is told about.
pub(super) fn only_streams_and(command: &mut Command, wanted: Option<RawFd>) {
    // The place for the list is made here: the new process may not ask for memory.
    let mut files = vec![0; MOST];
    let mut room = vec![[0; 2]; MOST];
    // SAFETY: it only asks the system, and takes no memory and no lock. The new process has one thread, so nothing is opened
    // between the look and the start of the program.
    unsafe {
        command.pre_exec(move || {
            umask(NEW_FILES);
            // One that waits for no signal goes on so too.
            SigSet::empty().thread_set_mask()?;
            for number in 1..=LAST_SIGNAL {
                // A program that is started with a signal ignored goes on ignoring it: the kernel could have been started so.
                // intentionally ignored: some numbers are no signal, and two cannot be changed.
                let _ = signal(number, SIG_DFL);
            }
            let count = open_files(&mut files, &mut room)?;
            for file in files[..count].iter().filter(|file| **file >= STREAMS) {
                mark(*file, FD_CLOEXEC)?;
            }
            wanted.map_or(Ok(()), |file| mark(file, 0))
        });
    }
}

/// Says whether the system closes a file when the program starts.
fn mark(file: RawFd, flags: c_int) -> Result<()> {
    // SAFETY: a number that is no open file gives an error and changes nothing.
    match unsafe { fcntl(file, F_SETFD, flags) } {
        -1 => Err(Error::last_os_error()),
        _ => Ok(()),
    }
}

/// The numbers of the open files of this process, and how many there are.
#[cfg(target_os = "macos")]
fn open_files(files: &mut [RawFd], room: &mut [[c_int; 2]]) -> Result<usize> {
    unsafe extern "C" {
        fn proc_pidinfo(
            pid: c_int,
            what: c_int,
            more: u64,
            buffer: *mut std::ffi::c_void,
            bytes: c_int,
        ) -> c_int;
    }
    /// `PROC_PIDLISTFDS`: for each file its number and its kind.
    const FILES: c_int = 1;
    let bytes = c_int::try_from(size_of_val(room)).unwrap_or(c_int::MAX);
    // SAFETY: the system writes at most as many bytes as the place has.
    let filled = unsafe {
        proc_pidinfo(
            nix::libc::getpid(),
            FILES,
            0,
            room.as_mut_ptr().cast(),
            bytes,
        )
    };
    let count = usize::try_from(filled).unwrap_or(0) / size_of::<[c_int; 2]>();
    // Each process here has its streams. A full place may have left a file out.
    if count == 0 || count >= room.len() {
        return Err(Error::from_raw_os_error(EMFILE));
    }
    for (file, [number, _]) in files.iter_mut().zip(&room[..count]) {
        *file = *number;
    }
    Ok(count)
}

#[cfg(not(target_os = "macos"))]
fn open_files(files: &mut [RawFd], _: &mut [[c_int; 2]]) -> Result<usize> {
    by_number(files, limit()?)
}

/// The same without a list of the system: each number is tried.
#[cfg_attr(
    target_os = "macos",
    allow(dead_code, reason = "only Linux needs it; its test runs everywhere")
)]
fn by_number(files: &mut [RawFd], end: RawFd) -> Result<usize> {
    let mut count = 0;
    for number in 0..end {
        // SAFETY: a question about a number.
        if unsafe { fcntl(number, F_GETFD) } == -1 {
            continue;
        }
        let Some(place) = files.get_mut(count) else {
            return Err(Error::from_raw_os_error(EMFILE));
        };
        *place = number;
        count += 1;
    }
    Ok(count)
}

/// No file of this process has this number or a higher one.
#[cfg_attr(
    target_os = "macos",
    allow(dead_code, reason = "only Linux needs it; its test runs everywhere")
)]
fn limit() -> Result<RawFd> {
    let mut limit = rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: the system writes into this one value.
    if unsafe { getrlimit(RLIMIT_NOFILE, &raw mut limit) } != 0 {
        return Err(Error::last_os_error());
    }
    Ok(RawFd::try_from(limit.rlim_cur).unwrap_or(RawFd::MAX))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;
    use std::os::fd::{AsRawFd, FromRawFd};

    /// A file with a text that stays open for children.
    fn left_open() -> File {
        let file = tempfile::tempfile().unwrap();
        (&file).write_all("ανοιχτό".as_bytes()).unwrap();
        mark(file.as_raw_fd(), 0).unwrap();
        file
    }

    fn sees(command: &mut Command) -> bool {
        command.output().unwrap().status.success()
    }

    /// A shell that ends well when it has the file. It must not redirect anything for the answer: `true <&10` always ends well,
    /// because the shell of macOS keeps its input under that number meanwhile.
    fn asks_about(number: RawFd) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &format!("[ -e /dev/fd/{number} ]")]);
        command
    }

    fn asks(file: &File) -> Command {
        asks_about(file.as_raw_fd())
    }

    /// The other tests here rest on the answer of that shell, whatever number their files get.
    #[test]
    fn a_shell_sees_a_file_under_every_number_and_no_other() {
        for number in 3..40 {
            let mut command = asks_about(number);
            only_streams(&mut command);
            assert!(!sees(&mut command), "{number}");
        }
        let file = left_open();
        let high = nix::fcntl::fcntl(&file, nix::fcntl::FcntlArg::F_DUPFD(10)).unwrap();
        // SAFETY: the number is new and nobody else has it.
        let high = unsafe { File::from_raw_fd(high) };
        assert!(high.as_raw_fd() >= 10);
        assert!(sees(&mut asks(&high)));
    }

    #[test]
    fn a_program_has_its_streams_and_what_it_is_told_about() {
        let (one, other) = (left_open(), left_open());
        assert!(sees(&mut asks(&one)));
        for file in [&one, &other] {
            let mut command = asks(file);
            only_streams(&mut command);
            assert!(!sees(&mut command));
        }
        // The wanted one needs no open door here: it is opened for this program alone.
        mark(one.as_raw_fd(), FD_CLOEXEC).unwrap();
        for (file, is_there) in [(&one, true), (&other, false)] {
            let mut command = asks(file);
            only_streams_and(&mut command, Some(one.as_raw_fd()));
            assert_eq!(sees(&mut command), is_there);
        }
        let mut command = Command::new("/bin/cat");
        only_streams(&mut command);
        assert!(sees(command.arg("/dev/null")));
    }

    #[test]
    fn both_ways_find_an_open_file() {
        let held = left_open();
        let mut files = vec![0; MOST];
        let count = open_files(&mut files, &mut vec![[0; 2]; MOST]).unwrap();
        assert!(files[..count].contains(&held.as_raw_fd()));
        assert!(limit().unwrap() > held.as_raw_fd());
        let count = by_number(&mut files, held.as_raw_fd() + 1).unwrap();
        assert_eq!(files[count - 1], held.as_raw_fd());
        assert!(files[..count].starts_with(&[0, 1, 2]));
        // Without room for all of them nobody can say that none was left out.
        let mut small = [0; 2];
        assert!(by_number(&mut small, held.as_raw_fd() + 1).is_err());
        assert!(open_files(&mut small, &mut [[0; 2]; 2]).is_err());
    }
}
