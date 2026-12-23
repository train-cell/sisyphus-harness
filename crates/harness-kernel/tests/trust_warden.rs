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
    /// what watches over them.
    fn alive(&self) -> Vec<String> {
        let done = Command::new("/bin/ps")
            .args(["-axo", "pid=,command="])
            .output()
            .expect("the list of processes");
        let boxes = self.boxes.join("harness-box-");
        String::from_utf8_lossy(&done.stdout)
            .lines()
            .filter(|line| line.contains(&self.mark) || line.contains(boxes.to_str().unwrap()))
            .map(|line| line.chars().take(120).collect())
            .collect()
    }

    /// The private folders that had a warden. A kernel that is killed in the moment before leaves an empty one, and no process.
    fn folders(&self) -> usize {
        let all = std::fs::read_dir(&self.boxes).unwrap();
        all.filter(|entry| entry.as_ref().unwrap().path().join("ready").exists())
            .count()
    }

    /// Waits until nothing is left, and says how long that took.
    fn end(&self, since: Instant, what: &str) -> Duration {
        loop {
            let (alive, folders) = (self.alive(), self.folders());
            if alive.is_empty() && folders == 0 {
                return since.elapsed();
            }
            assert!(
                since.elapsed() < LIMIT,
                "{what}: {folders} folders and {alive:#?}"
            );
            std::thread::sleep(Duration::from_millis(5));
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
            assert!(start.elapsed() < Duration::from_secs(30), "no command");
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
    let mut before = 0;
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
            time
        })
        .collect();
    assert!(before > 0, "no kill came before the command");
    say(&format!("a start, {before} before the command"), times);
}

/// A path that this test made is the only thing that the helper above looks for.
#[test]
fn an_unmarked_program_is_not_seen() {
    let scene = Scene::new(9999);
    assert!(Path::new(&scene.boxes).is_dir());
    assert_eq!(scene.alive(), Vec::<String>::new());
}
