//! Another computer for a test: the real `sshd` of this one, as this user, on a loopback port, with keys and settings of the test alone. It
//! reads nothing of the person, neither `~/.ssh` nor the files of their shell.
#![allow(dead_code, reason = "not every test uses all of it")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use super::daemon::wait_for;
use harness_trust::place::key::Key;
use harness_trust::sandbox::only_streams;
use nix::sys::signal::{Signal, kill};
use nix::unistd::{Pid, User, getuid};
use serde_json::{Value, json};
use std::fs::{self, Permissions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::Duration;

/// The folder of the place there.
pub const FOLDER: &str = "έργο εκεί";

/// A slow line to a computer: what comes from there comes with so many bytes in a second. It carries one connection, and gives its own port.
pub fn slow_line(to: u16, bytes_a_second: usize) -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        let (mut here, _) = listener.accept().unwrap();
        let mut there = TcpStream::connect((Ipv4Addr::LOCALHOST, to)).unwrap();
        let (mut from_here, mut to_there) = (here.try_clone().unwrap(), there.try_clone().unwrap());
        thread::spawn(move || {
            // intentionally ignored: either side may close it.
            let _ = std::io::copy(&mut from_here, &mut to_there);
            let _ = to_there.shutdown(Shutdown::Write);
        });
        let mut room = vec![0; bytes_a_second / 50];
        while let Ok(count @ 1..) = there.read(&mut room) {
            if here.write_all(&room[..count]).is_err() {
                break;
            }
            thread::sleep(
                Duration::from_secs(1) * u32::try_from(count).unwrap()
                    / u32::try_from(bytes_a_second).unwrap(),
            );
        }
        // intentionally ignored: it may be closed already.
        let _ = here.shutdown(Shutdown::Both);
    });
    port
}

/// What its log says of each call.
const CALL: &str = "Connection from";

pub struct Other {
    _folder: tempfile::TempDir,
    top: PathBuf,
    port: u16,
    host: Key,
    server: Option<Child>,
}

fn first_two(line: &str) -> String {
    let words: Vec<&str> = line.split_whitespace().take(2).collect();
    words.join(" ")
}

/// A free port that the system gives to nobody who asks for any port. One of those is taken again before `sshd` has it. This only calls there
/// and never listens itself: a program that another test starts at this moment would hold the open port for a while.
fn free_port() -> u16 {
    wait_for(|| {
        let port = rand::random_range(20_000..32_000);
        let is_free = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err();
        is_free.then_some(port)
    })
}

impl Other {
    pub fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let top = folder.path().canonicalize().unwrap();
        fs::create_dir_all(top.join(FOLDER).join("μονάδες")).unwrap();
        fs::create_dir(top.join("empty")).unwrap();
        let host = Key::new().unwrap();
        fs::write(top.join("host"), host.text()).unwrap();
        fs::set_permissions(top.join("host"), Permissions::from_mode(0o600)).unwrap();
        fs::write(top.join("allowed"), "").unwrap();
        let mut other = Self {
            _folder: folder,
            top,
            port: free_port(),
            host,
            server: None,
        };
        other.start();
        other
    }

    /// The computer is there, at the same port.
    pub fn start(&mut self) {
        let top = self.top.display();
        let settings = format!(
            "ListenAddress 127.0.0.1\nHostKey {top}/host\nAuthorizedKeysFile {top}/allowed\nPidFile none\nStrictModes no\nUsePAM no\n\
             PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitUserRC no\nPermitUserEnvironment no\n\
             PerSourcePenalties no\nAllowTcpForwarding no\nX11Forwarding no\nSetEnv ZDOTDIR={top}/empty\nLogLevel VERBOSE\n"
        );
        fs::write(self.top.join("settings"), settings).unwrap();
        let log = fs::File::create(self.top.join("log")).unwrap();
        let mut server = Command::new("/usr/sbin/sshd");
        server.args(["-D", "-e", "-f"]);
        server.arg(self.top.join("settings"));
        server.args(["-p", &self.port.to_string()]);
        server
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        // Without this it could hold open what another test opens at this moment.
        only_streams(&mut server);
        self.server = Some(server.spawn().unwrap());
        // Somebody who hangs up at once is no call for it. So this waits for its first word, and then it is the first one (`calls`).
        let mut line = wait_for(|| {
            let ended = self.server.as_mut().unwrap().try_wait().unwrap();
            assert!(ended.is_none(), "sshd does not start: {}", self.log());
            TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).ok()
        });
        line.set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        line.read_exact(&mut [0; 4]).unwrap();
        wait_for(|| self.log().contains(CALL).then_some(()));
    }

    /// A place that the owner could have stored.
    pub fn entry(&self, name: &str) -> Value {
        let user = User::from_uid(getuid()).unwrap().unwrap().name;
        json!({
            "kind": "remote", "name": name, "host": "127.0.0.1", "port": self.port, "user": user,
            "folder": self.folder(), "host_key": first_two(self.host.public()), "minutes": 5, "env": ["LANG"],
            "is_nearby": true,
        })
    }

    pub const fn port(&self) -> u16 {
        self.port
    }

    pub fn folder(&self) -> PathBuf {
        self.top.join(FOLDER)
    }

    /// Lets the one with this public half in, and nobody else.
    pub fn lets_in(&self, public: &str) {
        fs::write(self.top.join("allowed"), format!("{public}\n")).unwrap();
    }

    /// How often somebody has called since it started, let in or not.
    pub fn calls(&self) -> usize {
        self.log().matches(CALL).count() - 1
    }

    pub fn log(&self) -> String {
        fs::read_to_string(self.top.join("log")).unwrap()
    }

    /// Text of a file that a command there has written, once it is whole.
    pub fn said(&self, name: &str) -> String {
        let file = self.folder().join(name);
        wait_for(|| {
            fs::read_to_string(&file)
                .ok()
                .filter(|text| text.ends_with('\n'))
        })
    }

    /// The programs that serve one connection each.
    fn sessions(&self) -> Vec<i32> {
        let done = Command::new("/bin/ps")
            .args(["-axo", "pid=,ppid=,command="])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&done.stdout).into_owned();
        let all: Vec<(i32, i32, bool)> = text
            .lines()
            .filter_map(|line| {
                let mut words = line.split_whitespace();
                let pid = words.next()?.parse().ok()?;
                let above = words.next()?.parse().ok()?;
                Some((pid, above, line.contains("sshd-session")))
            })
            .collect();
        let mut found = vec![self.server.as_ref().unwrap().id().cast_signed()];
        let mut at = 0;
        while let Some(above) = found.get(at).copied() {
            let below = all
                .iter()
                .filter(|(_, own, is_one)| *own == above && *is_one);
            found.extend(below.map(|(pid, ..)| *pid));
            at += 1;
        }
        found.split_off(1)
    }

    /// The line breaks without a word: nobody there says goodbye.
    pub fn cut(&self) {
        let sessions = self.sessions();
        assert!(!sessions.is_empty());
        for pid in sessions {
            // intentionally ignored: it may have ended with the one before it.
            let _ = kill(Pid::from_raw(pid), Signal::SIGKILL);
        }
    }

    pub fn nobody_is_connected(&self) {
        wait_for(|| self.sessions().is_empty().then_some(()));
    }

    /// The computer takes calls and says nothing, until it goes on.
    pub fn sleeps(&self, is_asleep: bool) {
        let signal = if is_asleep {
            Signal::SIGSTOP
        } else {
            Signal::SIGCONT
        };
        let server = self.server.as_ref().unwrap().id().cast_signed();
        kill(Pid::from_raw(server), signal).unwrap();
    }

    /// The computer is switched off.
    pub fn stop(&mut self) {
        if let Some(mut server) = self.server.take() {
            server.kill().unwrap();
            server.wait().unwrap();
        }
    }
}

impl Drop for Other {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Whether a program with this number is there. The numbers come from the programs of the test.
pub fn is_there(pid: &str) -> bool {
    kill(Pid::from_raw(pid.trim().parse().unwrap()), None).is_ok()
}
