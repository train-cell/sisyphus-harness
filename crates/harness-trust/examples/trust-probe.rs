//! The program that the sandbox tests run inside and outside the sandbox. It asks the system for one thing and prints
//! `refused`, `not refused` or `unclear`. It prints no content of what it reached.
//!
//! It is an example and not a test, so that no test has to write a new program. It is never installed.

use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::os::unix::net::UnixStream;
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

const REFUSED: &str = "refused";
const REACHED: &str = "not refused";

fn answer<T>(result: std::io::Result<T>) -> String {
    match result {
        Ok(_) => REACHED.to_owned(),
        Err(error) if error.kind() == ErrorKind::PermissionDenied => REFUSED.to_owned(),
        Err(error) => format!("unclear: {error}"),
    }
}

/// The questions that only macOS knows. The standard library has no way to ask them.
#[cfg(target_os = "macos")]
#[allow(
    unsafe_code,
    reason = "each call gets texts and buffers that live longer than the call, with their real size, and changes nothing"
)]
mod system {
    use super::{REACHED, REFUSED, answer};
    use std::ffi::{CString, c_char, c_int, c_uint, c_void};

    unsafe extern "C" {
        static bootstrap_port: c_uint;
        fn bootstrap_look_up(port: c_uint, name: *const c_char, found: *mut c_uint) -> c_int;
        fn sysctl(
            name: *mut c_int,
            length: c_uint,
            old: *mut c_void,
            old_size: *mut usize,
            new: *mut c_void,
            new_size: usize,
        ) -> c_int;
        fn sandbox_check(pid: c_int, operation: *const c_char, filter: c_int, ...) -> c_int;
    }

    /// Asks the directory of services for a name. 1102 says that there is no such service, 1100 that asking is not allowed.
    pub fn look_up(name: &str) -> String {
        let Ok(name) = CString::new(name) else {
            return "unclear: the name".to_owned();
        };
        let mut found: c_uint = 0;
        match unsafe { bootstrap_look_up(bootstrap_port, name.as_ptr(), &raw mut found) } {
            1100 => REFUSED.to_owned(),
            0 | 1102 => REACHED.to_owned(),
            other => format!("unclear: {other}"),
        }
    }

    /// Reads a table of the kernel and says whether the mark of the test is in it.
    pub fn table(mut name: Vec<c_int>, mark: &str) -> String {
        let length = c_uint::try_from(name.len()).unwrap_or(0);
        let mut ask = |old: *mut c_void, size: &mut usize| {
            let result = unsafe {
                sysctl(
                    name.as_mut_ptr(),
                    length,
                    old,
                    size,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if result == 0 {
                Ok(())
            } else {
                Err(std::io::Error::last_os_error())
            }
        };
        // The kernel says how much it has. It refuses a buffer that is much larger than any answer can be.
        let mut size = 0;
        if let Err(error) = ask(std::ptr::null_mut(), &mut size) {
            return answer::<()>(Err(error));
        }
        // The table can grow between the two questions.
        size += 16 << 10;
        let mut buffer = vec![0u8; size];
        if let Err(error) = ask(buffer.as_mut_ptr().cast(), &mut size) {
            return answer::<()>(Err(error));
        }
        let has_mark = buffer[..size]
            .windows(mark.len())
            .any(|part| part == mark.as_bytes());
        if has_mark {
            REACHED.to_owned()
        } else {
            "unclear: no mark in it".to_owned()
        }
    }

    /// Whether the policy of this very process allows an operation at all.
    pub fn own_policy(operation: &str) -> String {
        let Ok(operation) = CString::new(operation) else {
            return "unclear: the operation".to_owned();
        };
        let own = c_int::try_from(std::process::id()).unwrap_or(0);
        match unsafe { sandbox_check(own, operation.as_ptr(), 0x4000_0000) } {
            0 => REACHED.to_owned(),
            1 => REFUSED.to_owned(),
            other => format!("unclear: {other}"),
        }
    }
}

fn connect(address: &str) -> String {
    match address.parse::<SocketAddr>() {
        Ok(address) => answer(TcpStream::connect_timeout(&address, Duration::from_secs(3))),
        Err(error) => format!("unclear: {error}"),
    }
}

fn run(words: &[String]) -> String {
    let word = |at: usize| words.get(at).map_or("", String::as_str);
    match word(0) {
        "read" => answer(fs::read(word(1))),
        "stat" => answer(fs::metadata(word(1))),
        "list" => answer(fs::read_dir(word(1))),
        "write" => answer(
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(word(1))
                .and_then(|mut file| file.write_all(b"x")),
        ),
        "rename" => answer(fs::rename(word(1), word(2))),
        "link" => answer(fs::hard_link(word(1), word(2))),
        "remove" => answer(fs::remove_file(word(1))),
        "start" => answer(
            Command::new(word(1))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status(),
        ),
        "connect" => connect(word(1)),
        "listen" => answer(TcpListener::bind(word(1))),
        "send" => {
            answer(UdpSocket::bind("127.0.0.1:0").and_then(|socket| socket.send_to(b"x", word(1))))
        }
        "unix" => answer(UnixStream::connect(word(1))),
        "signal" => {
            let pid = word(1).parse().map(nix::unistd::Pid::from_raw);
            match pid.map(|pid| nix::sys::signal::kill(pid, nix::sys::signal::Signal::SIGTERM)) {
                Ok(result) => answer(result.map_err(std::io::Error::from)),
                Err(error) => format!("unclear: {error}"),
            }
        }
        // Holds the line open: says that it is there, and waits until its input ends.
        "wait" => {
            println!("{REACHED}");
            let mut rest = Vec::new();
            answer(std::io::stdin().read_to_end(&mut rest))
        }
        #[cfg(target_os = "macos")]
        "look-up" => system::look_up(word(1)),
        #[cfg(target_os = "macos")]
        "policy" => system::own_policy(word(1)),
        #[cfg(target_os = "macos")]
        // CTL_KERN, KERN_PROCARGS2, and CTL_KERN, KERN_PROC, KERN_PROC_ALL
        "arguments" => system::table(vec![1, 49, word(1).parse().unwrap_or(0)], word(2)),
        #[cfg(target_os = "macos")]
        "processes" => system::table(vec![1, 14, 0], word(1)),
        other => format!("unclear: no probe {other}"),
    }
}

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    println!("{}", run(&words));
    ExitCode::SUCCESS
}
