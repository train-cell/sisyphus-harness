//! Shared helpers of the kernel tests: a temporary app home, the real kernel binary and a small
//! line client. The client is also the reference that the TypeScript and Python clients follow
//! (see `crates/harness-kernel/README.md`).
#![allow(
    dead_code,
    unused_imports,
    clippy::expect_used,
    clippy::unwrap_used,
    clippy::panic
)]

pub mod ability;
pub mod below;
pub mod candidates;
pub mod client;
pub mod code;
pub mod desk;
pub mod devices;
pub mod evolving;
pub mod fake;
pub mod in_process;
pub mod installed;
pub mod jobs;
pub mod kills;
pub mod loss;
pub mod machine;
pub mod messages;
pub mod models;
pub mod parts;
pub mod places;
pub mod provider;
pub mod review;
pub mod sandbox;
pub mod seen;
pub mod tls;
pub mod traces;
pub mod work;

use serde_json::Value;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

pub use client::Client;

/// A temporary `$APP_HOME`. It is removed when the test ends.
pub struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    pub fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("a temporary folder"),
        }
    }

    /// The app home itself: a folder inside the temporary folder, so that its mode can be set.
    pub fn path(&self) -> PathBuf {
        self.dir.path().join("home")
    }

    pub fn socket(&self) -> PathBuf {
        self.path().join("run").join("kernel.sock")
    }

    pub fn lock(&self) -> PathBuf {
        self.path().join("run").join("kernel.lock")
    }

    /// The token file of the owner or of the system, as the kernel wrote it at its start.
    /// A file in the temporary folder, outside the app home: the proof file of a fault point.
    pub fn marker(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    pub fn token(&self, name: &str) -> String {
        std::fs::read_to_string(self.path().join("run").join(name))
            .expect("the token file")
            .trim()
            .to_owned()
    }
}

/// The kernel binary that Cargo built for this test run.
pub fn kernel_binary() -> &'static str {
    env!("CARGO_BIN_EXE_harness-kernel")
}

/// Puts this kernel at another place, for a test in which it has to find another checkout: it looks for that beside its program. A second name of
/// the same file is no new program for macOS, which looks through each new one before its first start, one after the other. The temporary folder
/// can lie on another disk, where no second name is possible. Whoever writes over the kernel there needs a real copy: this one is the kernel of
/// all tests. For the same reason nothing may stand at that place yet, because a copy would go into what it names.
pub fn kernel_goes_to(place: &Path) {
    match std::fs::hard_link(kernel_binary(), place) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            panic!("something stands at {} already", place.display())
        }
        Err(_) => {
            std::fs::copy(kernel_binary(), place).expect("a copy of the kernel");
        }
    }
}

/// A running kernel. It is stopped with SIGTERM when it is dropped. Its standard input is a pipe that this process
/// holds, and the kernel stops when that pipe closes, so a kernel also ends when its test program is killed hard.
pub struct Kernel {
    pub child: Child,
    pub home: PathBuf,
    /// The write end of the kernel's standard input. Nothing is written to it; closing it stops the kernel.
    lifeline: ChildStdin,
}

impl Kernel {
    /// Stops the kernel with SIGTERM and waits for its exit. Returns the exit code.
    pub fn stop(&mut self) -> Option<i32> {
        // The number of a program that has ended can belong to another one.
        if let Ok(Some(status)) = self.child.try_wait() {
            return status.code();
        }
        let pid = i32::try_from(self.child.id()).expect("a process id fits in i32");
        nix::sys::signal::kill(
            nix::unistd::Pid::from_raw(pid),
            nix::sys::signal::Signal::SIGTERM,
        )
        .ok();
        let status = self.child.wait().expect("the kernel exits");
        status.code()
    }
}

impl Drop for Kernel {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            self.child.kill().ok();
            self.child.wait().ok();
        }
    }
}

/// Starts the real kernel on `home` and waits until its socket answers.
pub fn start(home: &Home) -> Kernel {
    let kernel = spawn(home);
    wait_for_socket(&home.socket());
    kernel
}

/// Starts the real kernel without waiting for its socket. The caller decides what to expect.
pub fn spawn(home: &Home) -> Kernel {
    spawn_with_env(home, &[])
}

/// Starts the real kernel with extra environment variables, for example `HARNESS_FAULT` in the kill tests.
pub fn spawn_with_env(home: &Home, env: &[(&str, &str)]) -> Kernel {
    spawn_at(&home.path(), env)
}

/// Starts the real kernel on an app home that the caller owns. Its standard input is the pipe described at `Kernel`.
pub fn spawn_at(app_home: &Path, env: &[(&str, &str)]) -> Kernel {
    spawn_with(app_home, &[], env)
}

/// The same, with more options on its command line.
pub fn spawn_with(app_home: &Path, options: &[&str], env: &[(&str, &str)]) -> Kernel {
    spawn_by(Command::new(kernel_binary()), app_home, options, env)
}

/// The same with a copy of the kernel, for a test that puts other programs beside it.
pub fn spawn_program(
    program: &Path,
    app_home: &Path,
    options: &[&str],
    env: &[(&str, &str)],
) -> Kernel {
    spawn_by(Command::new(program), app_home, options, env)
}

/// The same, by a command that becomes the kernel and gives it the words that follow.
pub fn spawn_by(
    mut program: Command,
    app_home: &Path,
    options: &[&str],
    env: &[(&str, &str)],
) -> Kernel {
    let mut child = program
        .arg("--app-home")
        .arg(app_home)
        .arg("--stop-when-stdin-closes")
        .args(options)
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the kernel starts");
    let lifeline = child.stdin.take().expect("the kernel's standard input");
    Kernel {
        child,
        home: app_home.to_path_buf(),
        lifeline,
    }
}

/// This program holds the other end of each connection, and macOS gives it 256 open files at first.
pub fn more_files_for_this_test() {
    use nix::sys::resource::{Resource, getrlimit, setrlimit};
    let (_, most) = getrlimit(Resource::RLIMIT_NOFILE).expect("the limit is read");
    setrlimit(Resource::RLIMIT_NOFILE, most.min(4096), most).expect("more open files");
}

/// Waits until a socket accepts a connection. Only a test that fails waits two minutes: other full checks can make this computer
/// many times slower.
pub fn wait_for_socket(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel did not open its socket at {}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Only this user may read or write the file.
pub fn owner_only(path: &Path) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).expect("the mode");
}

/// The mode bits of a path, without the file type.
/// The time of this computer, as the ledger writes it.
pub fn now() -> String {
    use harness_ledger::{Clock, SystemClock, clock::utc_text};
    utc_text(SystemClock.now_ms())
}

pub fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path)
        .expect("the path exists")
        .permissions()
        .mode()
        & 0o777
}

/// The proof that a fault point killed a process: the marker file's JSON line, `{"fault", "count", "pid"}`.
/// `None` when the marker has no such line.
pub fn fault_proof(marker: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(marker).ok()?;
    text.lines()
        .find_map(|line| serde_json::from_str::<Value>(line).ok())
}
