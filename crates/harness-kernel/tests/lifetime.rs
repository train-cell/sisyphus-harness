//! A kernel that a test starts ends by itself when the test program dies, however it dies. A killed process runs no
//! drop code, so the end cannot come from `Drop`: the kernel reads its standard input, which the test program holds
//! as a pipe, and stops when that pipe closes. The test plays both parts: this binary runs itself again as the
//! "test program", which starts a kernel, is killed with SIGKILL, and the kernel must be gone a few seconds later.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const TEST_NAME: &str = "a_kernel_ends_when_the_test_program_is_killed_hard";
/// Set only in the run that plays the test program: the app home on which it starts its kernel.
const PROGRAM_HOME: &str = "HARNESS_LIFETIME_PROGRAM_HOME";
/// Set only in that run: the file where it publishes the process ID of its kernel.
const PROGRAM_PID_FILE: &str = "HARNESS_LIFETIME_PROGRAM_PID_FILE";

#[test]
fn a_kernel_ends_when_the_test_program_is_killed_hard() {
    if let (Ok(app_home), Ok(pid_file)) =
        (std::env::var(PROGRAM_HOME), std::env::var(PROGRAM_PID_FILE))
    {
        play_the_test_program(Path::new(&app_home), Path::new(&pid_file));
    }
    let home = Home::new();
    let pid_file = home.marker("kernel.pid");
    let program = std::env::current_exe().expect("this test program");
    let mut program = Program(
        Command::new(program)
            .args(["--exact", TEST_NAME, "--nocapture", "--test-threads=1"])
            .env(PROGRAM_HOME, home.path())
            .env(PROGRAM_PID_FILE, &pid_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("the test program starts"),
    );
    let kernel_pid = wait_for_pid(&pid_file, &mut program.0);
    // Kills the kernel if an assertion below fails, so that a failing run leaves nothing behind.
    let _kernel = Leftover(kernel_pid);
    program.0.kill().expect("the test program is killed");
    program.0.wait().expect("the killed test program is reaped");
    let deadline = Instant::now() + Duration::from_secs(120);
    while kernel_is_running(kernel_pid) {
        assert!(
            Instant::now() < deadline,
            "the kernel {kernel_pid} outlived the killed test program"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The part of this binary that plays the test program: it starts a kernel as every test does, publishes its process
/// ID and waits. The kernel stays in this function's scope, so it lives as long as this process does.
fn play_the_test_program(app_home: &Path, pid_file: &Path) -> ! {
    let kernel = common::spawn_at(app_home, &[]);
    common::wait_for_socket(&app_home.join("run").join("kernel.sock"));
    let partial = pid_file.with_extension("partial");
    std::fs::write(&partial, kernel.child.id().to_string()).expect("the process ID is written");
    std::fs::rename(&partial, pid_file).expect("the process ID is published");
    loop {
        std::thread::park();
    }
}

/// Waits until the test program has published its kernel's process ID.
fn wait_for_pid(pid_file: &Path, program: &mut Child) -> i32 {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(pid) = std::fs::read_to_string(pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<i32>().ok())
        {
            return pid;
        }
        if let Ok(Some(status)) = program.try_wait() {
            panic!("the test program ended before its kernel started: {status}");
        }
        assert!(
            Instant::now() < deadline,
            "the test program did not publish its kernel"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// True while the process is a kernel of this binary and has not ended. A zombie has ended; a process with another
/// program under the same ID is not the kernel.
fn kernel_is_running(pid: i32) -> bool {
    let out = Command::new("ps")
        .args(["-o", "stat=,command=", "-p", &pid.to_string()])
        .output()
        .expect("ps runs");
    let line = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let mut fields = line.splitn(2, char::is_whitespace);
    let stat = fields.next().unwrap_or("");
    let command = fields.next().unwrap_or("").trim_start();
    !stat.is_empty() && !stat.starts_with('Z') && command.starts_with(common::kernel_binary())
}

/// The test program, killed when the test ends whatever the outcome.
struct Program(Child);

impl Drop for Program {
    fn drop(&mut self) {
        self.0.kill().ok();
        self.0.wait().ok();
    }
}

/// Kills the kernel with SIGKILL when it is still running at the end of the test.
struct Leftover(i32);

impl Drop for Leftover {
    fn drop(&mut self) {
        if kernel_is_running(self.0) {
            nix::sys::signal::kill(
                nix::unistd::Pid::from_raw(self.0),
                nix::sys::signal::Signal::SIGKILL,
            )
            .ok();
        }
    }
}

fn wait_until_gone(pid: i32, why: &str) {
    let deadline = Instant::now() + Duration::from_secs(120);
    while kernel_is_running(pid) {
        assert!(Instant::now() < deadline, "{why}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Nobody can reach a kernel whose socket file is gone, but it would still hold the lock, so no other kernel could start.
#[test]
fn a_kernel_whose_socket_is_gone_stops_and_the_next_one_starts() {
    let home = Home::new();
    let first = common::start(&home);
    let pid = i32::try_from(first.child.id()).expect("a process ID");
    std::fs::remove_file(home.socket()).expect("the socket goes");
    wait_until_gone(pid, "a kernel that nobody can reach goes on");
    let _second = common::start(&home);
    let answer = common::Client::connect(&home.socket()).handshake(None);
    assert!(answer.get("result").is_some(), "{answer}");
}

/// When the run folder is replaced, the socket in it belongs to somebody else. The kernel ends and leaves it alone.
#[test]
fn a_kernel_that_ends_leaves_a_socket_that_is_not_its_own_alone() {
    let home = Home::new();
    let first = common::start(&home);
    let pid = i32::try_from(first.child.id()).expect("a process ID");
    let run = home.path().join("run");
    std::fs::rename(&run, home.path().join("run-before")).expect("the run folder moves");
    std::fs::create_dir(&run).expect("a new run folder");
    let _other = std::os::unix::net::UnixListener::bind(home.socket()).expect("another socket");
    wait_until_gone(pid, "a kernel whose socket was replaced goes on");
    std::os::unix::net::UnixStream::connect(home.socket())
        .expect("the other socket is still there");
}

/// The folders are private, and so is every file in them: a copy of the ledger or of the log that keeps its rights is not
/// readable by others.
#[test]
fn every_file_of_the_app_home_is_for_this_user_only() {
    let home = Home::new();
    let _kernel = common::start(&home);
    let mut folders = vec![home.path().to_path_buf()];
    let mut open = Vec::new();
    let mut names = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).expect("a folder of the app home") {
            let path = entry.expect("an entry").path();
            let meta = std::fs::symlink_metadata(&path).expect("its rights");
            let mode = std::os::unix::fs::PermissionsExt::mode(&meta.permissions());
            if mode & 0o077 != 0 {
                open.push(format!("{} {:o}", path.display(), mode & 0o777));
            }
            if meta.is_dir() {
                folders.push(path.clone());
            }
            names.push(path.file_name().expect("a name").to_owned());
        }
    }
    assert!(open.is_empty(), "others may read these: {open:?}");
    for name in ["ledger.sqlite", "ledger.sqlite-wal", "kernel.log"] {
        assert!(names.iter().any(|found| found == name), "{name} is there");
    }
}
