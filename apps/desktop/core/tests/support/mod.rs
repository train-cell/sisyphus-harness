//! What the tests with real processes share: the real `web` command of this checkout, in a home of its own.
#![allow(dead_code)]
use desktop_core::child::Launch;
use nix::fcntl::{Flock, FlockArg};
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub const WAIT: Duration = Duration::from_secs(60);

/// Node writes its compiled code into the home when the first program there ends, about 10 MB in many files. Each test has a new home, so
/// beside the other tests that end took longer than the shell waits for its server. The words are those of Node.
pub const KEEPS_NO_CODE: &str = "NODE_DISABLE_COMPILE_CACHE";

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("the repository root")
}

/// A home with a kernel of its own. The kernel is a child of the test and ends with it, also when the test is killed.
pub struct Desk {
    kernel: Child,
    pub home: PathBuf,
    pub project: PathBuf,
    root: tempfile::TempDir,
}

/// A short path, because the socket of the kernel lies in the home and its name has a limit.
pub fn desk() -> Desk {
    let root = tempfile::Builder::new()
        .prefix("dt-")
        .tempdir_in("/tmp")
        .expect("a folder");
    let home = root.path().join("home");
    let project = root.path().join("project");
    fs::create_dir(&home).expect("a home");
    fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).expect("a private home");
    fs::create_dir(&project).expect("a project");
    let kernel = Command::new(kernel_program())
        .arg("--app-home")
        .arg(&home)
        .arg("--stop-when-stdin-closes")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("the kernel starts");
    let socket = home.join("run/kernel.sock");
    assert!(
        until(|| UnixStream::connect(&socket).is_ok()),
        "the kernel does not answer"
    );
    Desk {
        kernel,
        home,
        project,
        root,
    }
}

pub fn kernel_program() -> PathBuf {
    PathBuf::from(
        std::env::var_os("HARNESS_KERNEL_BIN")
            .expect("HARNESS_KERNEL_BIN must name the kernel of this checkout"),
    )
}

pub fn node() -> PathBuf {
    PathBuf::from(std::env::var_os("NODE").unwrap_or_else(|| OsString::from("node")))
}

/// The command of this checkout: Node with the program, and then the words that the window always gives.
pub fn launch_in(home: &Path, project: &Path) -> Launch {
    let mut launch = Launch::web(&node(), project, home);
    let program = repo_root().join("packages/cli/src/bin.ts");
    launch.args.insert(0, program.into_os_string());
    launch.env.push((KEEPS_NO_CODE.into(), "1".into()));
    launch
}

impl Desk {
    /// The home of the person in this test: what the system itself writes for a program goes there too.
    pub fn person(&self) -> &Path {
        self.root.path()
    }

    pub fn launch(&self) -> Launch {
        launch_in(&self.home, &self.project)
    }

    /// The kernel behind a line of shell that writes the number of its process into `list` first.
    pub fn counted_kernel(&self, list: &Path) -> OsString {
        self.kernel_that(&format!(
            "echo $$ >> '{}'\nexec '{}' \"$@\"",
            list.display(),
            kernel_program().display()
        ))
    }

    /// A program in the place of the kernel, whose file is there, and which does this.
    pub fn kernel_that(&self, does: &str) -> OsString {
        let place = self.person().join("other-kernel");
        let words = format!("#!/bin/sh\n{does}\n");
        fs::write(&place, words).expect("a program");
        fs::set_permissions(&place, fs::Permissions::from_mode(0o700))
            .expect("a program that runs");
        place.into_os_string()
    }

    /// Ends the kernel in the middle of its work, as a crash does. It is our own child.
    pub fn kill_kernel(&mut self) {
        self.kernel.kill().expect("our own kernel");
        self.kernel.wait().expect("its end");
    }

    /// Whether any kernel works in this home. The lock of the home says it, and nothing is started for the look.
    pub fn has_kernel(&self) -> bool {
        let Ok(file) = fs::File::open(self.home.join("run/kernel.lock")) else {
            return false;
        };
        Flock::lock(file, FlockArg::LockSharedNonblock).is_err()
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        // The end of its stdin is the end of this kernel.
        drop(self.kernel.stdin.take());
        // intentionally ignored: the kernel may have been killed by the test already
        let _ = self.kernel.wait();
    }
}

/// Looks until it is so, or until nobody waits any more.
pub fn until(mut is_so: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + WAIT;
    while Instant::now() < end {
        if is_so() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}
