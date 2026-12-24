//! macOS: a command does not outlive a kernel that was killed with SIGKILL, whatever the command has started and whenever the
//! kill comes (plan §8.4, Appendix B "Sandbox").
//!
//! Each process of these commands has a mark of its test among its words, and ends by itself after some seconds. The tests stop
//! only the kernel that they started.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{ask, decision, ok, project, run_in, shell, start_with_vault};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const RUN: &str = "run-1";
/// Nothing of a command is left so long after its kernel.
const LIMIT: Duration = Duration::from_secs(2);
/// Then the warden clears up and ends. That has no promise in seconds, and a busy machine only makes it longer.
const CLEARED: Duration = Duration::from_secs(120);
/// Four processes that ignore the polite signals: the command, a child, a child in a session of its own, and one in a session
/// of its own that also lost its parent. Each writes a line when it is there.
const FAMILY: &str = r#"/usr/bin/perl -MPOSIX -e 'my $mark = shift; $SIG{$_} = "IGNORE" for qw(TERM HUP INT);
sub here { open my $f, ">>", "born"; print $f "$$\n"; close $f; sleep 40; exit }
for my $kind (0 .. 2) { next if fork; POSIX::setsid() if $kind; if ($kind == 2) { exit if fork } here() }
here()' "#;

/// How often a kill is repeated. The proof for the trace sets fifty.
fn rounds() -> u32 {
    std::env::var("HARNESS_KILL_ROUNDS").map_or(4, |text| text.parse().expect("a number"))
}

struct Scene {
    home: Home,
    root: PathBuf,
    /// Where the kernel makes the private folders of its runs.
    boxes: PathBuf,
    mark: String,
}

impl Scene {
    fn new(round: u32) -> Self {
        let home = Home::new();
        let boxes = home.path().with_file_name("boxes");
        std::fs::create_dir(&boxes).unwrap();
        let mark = format!("mark-{}-{round}", std::process::id());
        let root = project(&home);
        Self {
            home,
            root,
            boxes: boxes.canonicalize().unwrap(),
            mark,
        }
    }

    /// Starts a kernel and sends it the command, with a yes of the owner. The answer is not waited for.
    fn start(&self) -> common::Kernel {
        let boxes = self.boxes.to_str().unwrap();
        let kernel = start_with_vault(&self.home, &[("TMPDIR", boxes)]);
        let mut system = self.home.system();
        let lease = run_in(&mut system, RUN, &self.root, "ask");
        let text = format!("{FAMILY}{}", self.mark);
        let question = ask(&mut system, "cmd-q", RUN, lease, &text);
        let approval = question["approval"]["approval_id"].clone();
        let yes = decision(&approval, true, 0);
        ok(&mut self.home.owner(), "trust.approval_resolve", yes);
        let run = json!({"command_id": "cmd-run", "run_id": RUN, "lease_epoch": lease, "request": shell(&text),
                         "approval_id": approval});
        let line =
            json!({"jsonrpc": "2.0", "id": "run", "method": "trust.run_sandboxed", "params": run});
        system.send_raw(&line.to_string());
        kernel
    }

    fn born(&self) -> usize {
        std::fs::read_to_string(self.root.join("born")).map_or(0, |text| text.lines().count())
    }

    /// The processes with the mark or with a private folder of this kernel among their words: the command, its children, and
    /// what watches over them. Only the begin of each line, for a message.
    fn alive(&self) -> Vec<String> {
        let whole = self.listed().into_iter();
        whole.map(|line| line.chars().take(120).collect()).collect()
    }

    /// The processes of the command itself. The mark is its last word.
    fn lives(&self) -> usize {
        let marked = |line: &&String| line.contains(&self.mark);
        self.listed().iter().filter(marked).count()
    }

    fn listed(&self) -> Vec<String> {
        let done = Command::new("/bin/ps")
            .args(["-axo", "pid=,command="])
            .output()
            .expect("the list of processes");
        let boxes = self.boxes.join("harness-box-");
        String::from_utf8_lossy(&done.stdout)
            .lines()
            .filter(|line| line.contains(&self.mark) || line.contains(boxes.to_str().unwrap()))
            .map(str::to_owned)
            .collect()
    }

    /// The private folders that had a warden. A kernel that is killed in the moment before leaves one, and no process.
    fn folders(&self) -> usize {
        let all = std::fs::read_dir(&self.boxes).unwrap();
        all.filter(|entry| entry.as_ref().unwrap().path().join("ready").exists())
            .count()
    }

    /// What a kernel does that starts a while later. It leaves a folder only when its maker was killed before the first file in it.
    fn next_kernel(&self) -> usize {
        let folders = || {
            let all = std::fs::read_dir(&self.boxes).unwrap();
            all.map(|entry| entry.unwrap().path()).collect::<Vec<_>>()
        };
        let left = folders();
        let then = std::time::SystemTime::now() - Duration::from_secs(100);
        for folder in &left {
            let maker = std::fs::File::options()
                .append(true)
                .open(folder.join("maker"));
            if let Ok(maker) = maker {
                maker.set_modified(then).unwrap();
            }
        }
        // A program that the killed kernel was just starting can have a copy of its lock until it runs, and on a busy computer that takes a
        // moment. So long the folder is not free, and a kernel lets it alone.
        let names = |folder: &std::path::PathBuf| {
            let all = std::fs::read_dir(folder).unwrap();
            all.map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>()
        };
        let since = Instant::now();
        loop {
            harness_trust::sandbox::warden::end_left_runs(&self.boxes);
            let full = folders().into_iter().map(|folder| (names(&folder), folder));
            let full: Vec<_> = full.filter(|(names, _)| !names.is_empty()).collect();
            if full.is_empty() {
                return left.len();
            }
            let time = since.elapsed();
            assert!(
                time < Duration::from_secs(20),
                "still there after {time:?}: {full:?}"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Waits until nothing is left, and says when a program of the command was seen for the last time. It looks on until the warden and
    /// the folder are gone too, because a command that was just starting can still appear.
    fn end(&self, since: Instant, what: &str) -> Duration {
        let mut last = Duration::ZERO;
        loop {
            let now = since.elapsed();
            if self.lives() > 0 {
                last = now;
                assert!(now < LIMIT, "{what}: {:#?}", self.alive());
            }
            let (alive, folders) = (self.alive(), self.folders());
            if alive.is_empty() && folders == 0 {
                return last;
            }
            assert!(now < CLEARED, "{what}: {folders} folders and {alive:#?}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// The home and the folders of the runs go only after everybody who works in them. A test that failed in the middle leaves its
/// kernel to be killed, and then its wardens still look for the command by the files in these folders.
impl Drop for Scene {
    fn drop(&mut self) {
        // Each command ends by itself after 40 seconds.
        let start = Instant::now();
        while !self.alive().is_empty() && start.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn say(what: &str, mut times: Vec<Duration>) {
    times.sort_unstable();
    let at = |part: usize| times[(times.len() * part / 100).min(times.len() - 1)];
    println!(
        "{what}: {} rounds, p50 {:?}, p95 {:?}, longest {:?}",
        times.len(),
        at(50),
        at(95),
        at(100)
    );
}

#[test]
fn a_command_does_not_outlive_a_killed_kernel() {
    let times = (0..rounds()).map(|round| {
        let scene = Scene::new(round);
        let mut kernel = scene.start();
        let start = Instant::now();
        while scene.born() < 4 {
            assert!(start.elapsed() < Duration::from_secs(120), "no command");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(scene.alive().len() >= 4, "{:?}", scene.alive());
        // SIGKILL, to the process that this test started.
        kernel.child.kill().unwrap();
        let since = Instant::now();
        kernel.child.wait().unwrap();
        scene.end(since, "a running command")
    });
    say("a running command", times.collect());
}

/// The kill comes at any moment of the start, also when the command was started and is not in its sandbox yet.
#[test]
fn a_command_that_was_just_starting_does_not_run_on() {
    let rounds = rounds() * 3;
    let (mut before, mut left) = (0, 0);
    let times: Vec<Duration> = (0..rounds)
        .map(|round| {
            let scene = Scene::new(1000 + round);
            let mut kernel = scene.start();
            std::thread::sleep(Duration::from_millis(u64::from(round * 240 / rounds)));
            before += u32::from(scene.born() == 0);
            kernel.child.kill().unwrap();
            let since = Instant::now();
            kernel.child.wait().unwrap();
            let time = scene.end(since, &format!("round {round} of {rounds}"));
            // Nobody comes later either.
            let born = scene.born();
            std::thread::sleep(Duration::from_millis(150));
            assert_eq!((scene.born(), scene.alive()), (born, Vec::new()));
            left += scene.next_kernel();
            time
        })
        .collect();
    assert!(before > 0, "no kill came before the command");
    println!("{left} folders were left for the next kernel");
    say(&format!("a start, {before} before the command"), times);
}

/// `pkill -9 harness-kernel` reaches the wardens too, because they are the same program. The next kernel does their work, and lets
/// the commands of other kernels alone.
#[test]
fn the_next_kernel_ends_what_a_killed_warden_left() {
    use nix::sys::signal::{Signal, kill};
    let (scene, mut other) = (Scene::new(5000), Scene::new(5001));
    other.boxes.clone_from(&scene.boxes);
    let mut kernel = scene.start();
    let _other_kernel = other.start();
    let start = Instant::now();
    while scene.born() < 4 || other.born() < 4 {
        assert!(start.elapsed() < Duration::from_secs(120), "no command");
        std::thread::sleep(Duration::from_millis(5));
    }
    // The kernel stands still, so that it does not see the end of its warden first.
    let pid = |text: &str| nix::unistd::Pid::from_raw(text.trim().parse().unwrap());
    let own = kernel.child.id().to_string();
    kill(pid(&own), Signal::SIGSTOP).unwrap();
    let wardens = Command::new("/usr/bin/pgrep")
        .args(["-P", &own, "-f", "sandbox-warden"])
        .output()
        .unwrap();
    for warden in String::from_utf8_lossy(&wardens.stdout).lines() {
        kill(pid(warden), Signal::SIGKILL).unwrap();
    }
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        scene.lives() >= 4,
        "somebody else ended it: {:?}",
        scene.alive()
    );
    let boxes = scene.boxes.to_str().unwrap().to_owned();
    let _next = start_with_vault(&scene.home, &[("TMPDIR", &boxes)]);
    let since = Instant::now();
    while scene.lives() > 0 {
        assert!(since.elapsed() < LIMIT, "{:?}", scene.alive());
        std::thread::sleep(Duration::from_millis(5));
    }
    // The folder of the run goes after its last program, and the one of the other kernel stays.
    while scene.folders() > 1 {
        assert!(since.elapsed() < CLEARED, "a folder is still there");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(other.lives() >= 4, "{:?}", other.alive());
    assert_eq!(scene.folders(), 1);
}

/// A path that this test made is the only thing that the helper above looks for.
#[test]
fn an_unmarked_program_is_not_seen() {
    let scene = Scene::new(9999);
    assert!(Path::new(&scene.boxes).is_dir());
    assert_eq!(scene.alive(), Vec::<String>::new());
}
