//! The folder of the stand-in for Docker (`tests/stand-ins/docker`): what a test says to it, and what it was asked.
#![allow(dead_code, reason = "not every test uses all of it")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use nix::sys::signal::{Signal, kill, killpg};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

pub struct Daemon {
    folder: tempfile::TempDir,
    top: PathBuf,
    /// Nobody answers on it. It is only there.
    _socket: UnixListener,
}

pub fn image() -> String {
    format!("registry.example.com/python@sha256:{}", "0a".repeat(32))
}

#[track_caller]
pub fn wait_for<T>(mut look: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(found) = look() {
            return found;
        }
        // Less than the two minutes that a command has: one that ends only because its time is over comes too late here.
        let is_late = start.elapsed() > Duration::from_secs(90);
        assert!(!is_late, "it does not come");
        thread::sleep(Duration::from_millis(5));
    }
}

impl Daemon {
    pub fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let top = folder.path().canonicalize().unwrap();
        fs::create_dir(top.join("d")).unwrap();
        let daemon = Self {
            _socket: UnixListener::bind(top.join("d/docker.sock")).unwrap(),
            folder,
            top,
        };
        daemon.has_images(&[&image()]);
        daemon
    }

    // stands in: `docker` with its daemon. Its own first lines say what it can show and what it cannot.
    pub fn program() -> PathBuf {
        let own = Path::new(env!("CARGO_MANIFEST_DIR"));
        own.join("../harness-trust/tests/stand-ins/docker")
            .canonicalize()
            .unwrap()
    }

    /// A folder of the test beside the one of the daemon.
    pub fn top(&self) -> &Path {
        &self.top
    }

    fn own(&self, name: &str) -> PathBuf {
        self.top.join("d").join(name)
    }

    /// A place that the owner could have stored.
    pub fn entry(&self, name: &str) -> Value {
        json!({
            "kind": "container", "name": name, "image": image(), "access": "read",
            "memory_mb": 256, "cpus": 1, "pids": 64, "minutes": 5,
            "program": Self::program(), "socket": self.own("docker.sock"),
        })
    }

    pub fn has_images(&self, images: &[&str]) {
        fs::write(self.own("images"), images.join("\n")).unwrap();
    }

    pub fn has_container(&self, name: &str, label: &str) {
        let folder = self.own("containers").join(name);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("label"), label).unwrap();
    }

    pub fn say(&self, word: &str) {
        fs::write(self.own(word), "").unwrap();
    }

    pub fn stop_saying(&self, word: &str) {
        fs::remove_file(self.own(word)).unwrap();
    }

    /// The daemon has a wish for a container, whatever becomes of the program that brought it.
    pub fn has_taken_one(&self) -> bool {
        self.own("taken").exists()
    }

    /// The words of each call, in order.
    pub fn calls(&self) -> Vec<Vec<String>> {
        let text = fs::read_to_string(self.own("calls")).unwrap_or_default();
        let mut calls: Vec<&str> = text.split("\u{1e}\n").collect();
        // What comes after the last end is nothing, or a call that is being written now.
        calls.pop();
        let whole = calls.into_iter();
        whole
            .map(|call| call.split('\u{1f}').skip(1).map(str::to_owned).collect())
            .collect()
    }

    /// The first call with this word.
    pub fn call(&self, word: &str) -> Option<Vec<String>> {
        self.calls().into_iter().find(|call| call[0] == word)
    }

    /// What stood around the last call: the variables that count, and how many files its home has.
    pub fn around(&self) -> BTreeMap<String, String> {
        let text = fs::read_to_string(self.own("around")).unwrap();
        text.lines()
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect()
    }

    /// The names of the containers that are there, in order.
    pub fn containers(&self) -> Vec<String> {
        let found = fs::read_dir(self.own("containers")).into_iter().flatten();
        let mut names: Vec<String> = found
            .flatten()
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    /// The holder of the one container whose record is there.
    pub fn holder(records: &Path) -> Pid {
        let done = Command::new("/bin/ps")
            .args(["-axo", "pid=,command="])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&done.stdout).into_owned();
        let word = format!("container-holder {}", records.display());
        let found: Vec<i32> = text
            .lines()
            .filter(|line| line.contains(&word))
            .map(|line| line.split_whitespace().next().unwrap().parse().unwrap())
            .collect();
        assert_eq!(found.len(), 1, "{found:?}");
        Pid::from_raw(found[0])
    }

    pub fn kill_holder(&self, records: &Path) {
        kill(Self::holder(records), Signal::SIGKILL).unwrap();
    }

    /// The `docker run` that this holder has started: its one child.
    pub fn kill_docker_run(&self, records: &Path) {
        let holder = Self::holder(records).to_string();
        let done = Command::new("/bin/ps")
            .args(["-axo", "pid=,ppid="])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&done.stdout).into_owned();
        let pairs = text.lines().filter_map(|line| line.trim().split_once(' '));
        let found: Vec<i32> = pairs
            .filter(|(_, above)| above.trim() == holder)
            .map(|(own, _)| own.parse().unwrap())
            .collect();
        assert_eq!(found.len(), 1, "{found:?}");
        kill(Pid::from_raw(found[0]), Signal::SIGKILL).unwrap();
    }
}

impl Drop for Daemon {
    /// A test that failed may leave containers. Each is a group of programs that this daemon has started.
    fn drop(&mut self) {
        for word in ["hangs", "stubborn"] {
            // intentionally ignored: most tests have not said it.
            let _ = fs::remove_file(self.own(word));
        }
        for name in self.containers() {
            let group = fs::read_to_string(self.own("containers").join(name).join("group"));
            if let Some(group) = group.ok().and_then(|group| group.trim().parse().ok()) {
                // intentionally ignored: it may have ended.
                let _ = killpg(Pid::from_raw(group), Signal::SIGKILL);
            }
        }
    }
}
