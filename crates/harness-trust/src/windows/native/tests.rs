//! These run on Windows only, in `windows.yml`. **Nobody has seen them green yet.** The runner there works as administrator, so they make
//! the sandbox without the question of `may_run`.

#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use super::container::{Container, clean};
use super::disk::ThisDisk;
use super::job::{Job, is_inside};
use super::link::{Listener, connect};
use super::run::Sandbox;
use crate::error::Code;
use crate::sandbox::spec::{End, Outcome, SandboxSpec, Stop};
use crate::windows::names::Place;
use crate::windows::pipe::{Account, name_of};
use crate::windows::wall::{Disk, Job as Limits, Reach, Rule, rights};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::Duration;
use tempfile::TempDir;

const SHELL: &str = r"C:\Windows\System32\cmd.exe";

/// A project, a home of the harness, a folder for results, and a file of the person beside them.
struct Shop {
    folder: TempDir,
}

impl Shop {
    fn new() -> Self {
        // Not in the temporary folder of the person: that lies among the settings, which nothing opens.
        let own = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/windows-tests");
        fs::create_dir_all(&own).unwrap();
        let folder = TempDir::new_in(own.canonicalize().unwrap()).unwrap();
        let shop = Self { folder };
        for name in ["app/src", "home", "results"] {
            fs::create_dir_all(shop.path(name)).unwrap();
        }
        fs::write(shop.path("app/a.txt"), "of the project").unwrap();
        fs::write(shop.path("app/.env"), "KEY=closed").unwrap();
        fs::write(shop.path("letter.txt"), "of the person").unwrap();
        shop
    }

    fn path(&self, name: &str) -> PathBuf {
        let mut path = self.folder.path().to_path_buf();
        path.extend(name.split('/'));
        path
    }

    fn place(&self, name: &str) -> Place {
        let place = Place::new(self.path(name).to_str().unwrap()).unwrap();
        ThisDisk.real(&place).unwrap().unwrap()
    }

    fn request(&self, words: &[&str]) -> SandboxSpec {
        let argv = [SHELL, "/d", "/c"].iter().chain(words);
        let argv = argv.map(|word| (*word).to_owned()).collect();
        let mut spec = SandboxSpec::new(argv, &self.path("app"));
        spec.results = Some(self.path("results"));
        spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
        spec.limits.wall = Duration::from_secs(60);
        spec
    }

    /// `cargo test` puts its programs into a job, and a command can only be started inside of that one when the screen stays open.
    fn sandbox(&self) -> Sandbox {
        Sandbox::new(&self.path("home"), !is_inside()).unwrap()
    }

    fn run(&self, words: &[&str]) -> Outcome {
        self.sandbox()
            .run(&self.request(words), &Stop::default())
            .unwrap()
    }

    /// The rules of everything here, as Windows shows them. An `(I)` stands before one that comes from a folder above.
    fn rules(&self) -> String {
        icacls(self.folder.path(), &["/t", "/c"])
    }
}

/// A junction, which needs no right that a usual program does not have.
fn link(from: &Path, to: &Path) {
    let plain = |path: &Path| Place::new(path.to_str().unwrap()).unwrap().text();
    let words = ["/d", "/c", "mklink", "/j", &plain(from), &plain(to)];
    let made = Command::new(SHELL).args(words).output().unwrap();
    assert!(made.status.success(), "{made:?}");
}

fn icacls(place: &Path, words: &[&str]) -> String {
    let program = r"C:\Windows\System32\icacls.exe";
    let shown = Command::new(program)
        .arg(place)
        .args(words)
        .output()
        .unwrap();
    assert!(shown.status.success(), "{shown:?}");
    String::from_utf8_lossy(&shown.stdout).into_owned()
}

#[test]
fn a_command_reads_the_project_and_nothing_else() {
    let shop = Shop::new();
    let read = shop.run(&["type", "a.txt"]);
    assert_eq!(read.end, End::Exited(0), "{read:?}");
    assert_eq!(read.stdout, b"of the project");
    assert_eq!(read.left_behind, 0, "{read:?}");
    let letter = shop.path("letter.txt");
    for closed in [".env", letter.to_str().unwrap()] {
        let read = shop.run(&["type", closed]);
        assert_ne!(read.end, End::Exited(0), "{closed}: {read:?}");
        assert!(read.stdout.is_empty(), "{closed}: {read:?}");
    }
}

#[test]
fn a_second_name_of_a_closed_file_opens_neither() {
    let shop = Shop::new();
    fs::hard_link(shop.path("app/.env"), shop.path("app/src/notes.txt")).unwrap();
    let names = ThisDisk.second_names(&shop.place("app/.env")).unwrap();
    assert_eq!(names, [shop.place("app/src/notes.txt")]);
    let before = shop.rules();
    for name in [r"src\notes.txt", ".env"] {
        let read = shop.run(&["type", name]);
        assert_ne!(read.end, End::Exited(0), "{name}: {read:?}");
        assert!(read.stdout.is_empty(), "{name}: {read:?}");
    }
    assert_eq!(shop.rules(), before);
}

#[test]
fn a_command_fills_the_results_and_changes_nothing_else() {
    let shop = Shop::new();
    let results = shop.path("results").join("new.txt");
    let filled = shop.run(&["copy", "a.txt", results.to_str().unwrap()]);
    assert_eq!(filled.end, End::Exited(0), "{filled:?}");
    assert_eq!(fs::read(&results).unwrap(), b"of the project");
    for words in [
        vec!["copy", "a.txt", "b.txt"],
        vec!["del", "/f", "a.txt"],
        vec!["ren", "a.txt", "b.txt"],
        vec!["mkdir", "b.txt"],
    ] {
        shop.run(&words);
        assert!(shop.path("app/a.txt").exists(), "{words:?}");
        assert!(!shop.path("app/b.txt").exists(), "{words:?}");
    }
}

#[test]
fn a_job_takes_the_rules_for_the_screen() {
    let limits = Limits {
        processes: 7,
        cpu: 30_000_000,
    };
    let job = Job::new(&limits, true).unwrap();
    assert_eq!(job.count().unwrap(), 0);
    // Nobody is in it, and that is no fault.
    job.end().unwrap();
}

#[test]
fn a_command_reaches_no_port_of_this_computer() {
    let shop = Shop::new();
    let door = TcpListener::bind("127.0.0.1:0").unwrap();
    door.set_nonblocking(true).unwrap();
    let address = format!("http://{}", door.local_addr().unwrap());
    let curl = r"C:\Windows\System32\curl.exe";
    let asked = shop.run(&[curl, "--max-time", "5", &address]);
    assert_ne!(asked.end, End::Exited(0), "{asked:?}");
    assert!(door.accept().is_err());
}

#[test]
fn every_rule_goes_with_its_run() {
    let shop = Shop::new();
    let before = shop.rules();
    assert!(before.contains("a.txt"), "{before}");
    shop.run(&["type", "a.txt"]);
    assert_eq!(shop.rules(), before);
    let notes = fs::read_dir(shop.path("home/runs/notes")).unwrap();
    assert_eq!(notes.count(), 0);
}

#[test]
fn a_place_that_takes_no_rule_from_above_stays_like_that() {
    let shop = Shop::new();
    // The rules from above become its own, and no other one comes from there any more.
    for name in ["app", "app/a.txt"] {
        icacls(&shop.path(name), &["/inheritance:d"]);
    }
    let before = shop.rules();
    // One closed file makes a run open every other one by itself.
    assert_eq!(shop.run(&["type", "a.txt"]).stdout, b"of the project");
    assert_eq!(shop.rules(), before);
}

#[test]
fn runs_at_the_same_time_lose_no_rule_of_each_other() {
    let shop = Shop::new();
    let before = shop.rules();
    let sandbox = shop.sandbox();
    thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for _ in 0..5 {
                    let request = shop.request(&["type", "a.txt"]);
                    let read = sandbox.run(&request, &Stop::default()).unwrap();
                    assert_eq!(read.stdout, b"of the project", "{read:?}");
                }
            });
        }
    });
    assert_eq!(shop.rules(), before);
}

#[test]
fn what_a_dead_run_has_left_goes_at_the_next_start() {
    let shop = Shop::new();
    let before = shop.rules();
    let notes = shop.path("home/runs/notes");
    let rule = Rule {
        place: shop.place("app"),
        rights: rights::READ,
        reach: Reach::Whole,
    };
    let mut dead = Container::new(&notes).unwrap();
    dead.give(std::slice::from_ref(&rule)).unwrap();
    dead.die();
    let mut alive = Container::new(&notes).unwrap();
    alive.give(&[rule]).unwrap();
    clean(&notes).unwrap();
    // The one that goes on keeps its rule and its note.
    assert_eq!(fs::read_dir(&notes).unwrap().count(), 1);
    assert_ne!(shop.rules(), before);
    alive.end().unwrap();
    assert_eq!(shop.rules(), before);
}

#[test]
fn what_was_moved_since_a_run_has_died_keeps_nobody_from_starting() {
    let shop = Shop::new();
    let notes = shop.path("home/runs/notes");
    let rules = ["app/a.txt", "app/src"].map(|name| Rule {
        place: shop.place(name),
        rights: rights::READ,
        reach: Reach::Whole,
    });
    let mut dead = Container::new(&notes).unwrap();
    dead.give(&rules).unwrap();
    dead.die();
    fs::remove_file(shop.path("app/a.txt")).unwrap();
    fs::rename(shop.path("app/src"), shop.path("app/old")).unwrap();
    link(&shop.path("app/src"), &shop.path("home"));
    let before = icacls(&shop.path("home"), &[]);
    clean(&notes).unwrap();
    assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);
    assert_eq!(icacls(&shop.path("home"), &[]), before);
}

#[test]
fn an_editor_saves_a_file_while_a_command_runs() {
    let shop = Shop::new();
    fs::write(shop.path("app/b.txt"), "goes").unwrap();
    let rules = ["app/a.txt", "app/b.txt"].map(|name| Rule {
        place: shop.place(name),
        rights: rights::READ,
        reach: Reach::Whole,
    });
    let mut run = Container::new(&shop.path("home/runs/notes")).unwrap();
    run.give(&rules).unwrap();
    fs::write(shop.path("app/new.txt"), "saved").unwrap();
    let before = icacls(&shop.path("app/new.txt"), &[]);
    fs::rename(shop.path("app/new.txt"), shop.path("app/a.txt")).unwrap();
    fs::remove_file(shop.path("app/b.txt")).unwrap();
    run.end().unwrap();
    assert_eq!(fs::read(shop.path("app/a.txt")).unwrap(), b"saved");
    let after = icacls(&shop.path("app/a.txt"), &[]);
    assert_eq!(after, before.replace("new.txt", "a.txt"));
}

#[test]
fn a_link_in_the_project_opens_nothing_where_it_leads() {
    let shop = Shop::new();
    fs::create_dir_all(shop.path("letters/new")).unwrap();
    fs::write(shop.path("letters/new/b.txt"), "of the person").unwrap();
    // One lies in a folder that is opened as a whole, and one beside a closed file.
    for name in ["app/src/there", "app/there"] {
        link(&shop.path(name), &shop.path("letters"));
    }
    let before = icacls(&shop.path("letters"), &["/t", "/c"]);
    for name in ["src", "."] {
        let read = shop.run(&["type", &format!(r"{name}\there\new\b.txt")]);
        assert_ne!(read.end, End::Exited(0), "{name}: {read:?}");
        assert!(read.stdout.is_empty(), "{name}: {read:?}");
    }
    assert_eq!(icacls(&shop.path("letters"), &["/t", "/c"]), before);
}

#[test]
fn a_link_that_a_command_makes_changes_no_rule_where_it_leads() {
    let shop = Shop::new();
    fs::create_dir_all(shop.path("letters/new")).unwrap();
    fs::write(shop.path("letters/new/b.txt"), "of the person").unwrap();
    let before = icacls(&shop.path("letters"), &["/t", "/c"]);
    let [there, letters] = ["results", "letters"].map(|name| shop.place(name).text());
    // Windows may refuse this to a container. The rules of the results are taken back afterwards in both cases.
    shop.run(&["mklink", "/j", &format!(r"{there}\there"), &letters]);
    assert_eq!(icacls(&shop.path("letters"), &["/t", "/c"]), before);
}

#[test]
fn a_command_ends_with_everything_that_it_started() {
    let shop = Shop::new();
    let endless = "for /l %i in (1,0,2) do @rem";
    let left = shop.run(&["start", "/b", "cmd", "/d", "/c", endless]);
    assert!(matches!(left.end, End::Exited(_)), "{left:?}");
    assert!(left.left_behind > 0, "{left:?}");

    let sandbox = shop.sandbox();
    let mut slow = shop.request(&[endless]);
    slow.limits.wall = Duration::from_secs(2);
    let slow = sandbox.run(&slow, &Stop::default()).unwrap();
    assert_eq!(slow.end, End::Deadline);

    let mut loud = shop.request(&["for /l %i in (1,0,2) do @echo loud"]);
    loud.limits.output_bytes = 1000;
    let loud = sandbox.run(&loud, &Stop::default()).unwrap();
    assert_eq!((loud.end, loud.stdout.len()), (End::OutputLimit, 1000));

    let stop = Stop::default();
    stop.now();
    let stopped = sandbox.run(&shop.request(&[endless]), &stop).unwrap();
    assert_eq!(stopped.end, End::Stopped);
}

#[test]
fn the_kernel_talks_with_a_program_of_the_same_person_and_not_with_a_command() {
    let shop = Shop::new();
    let home = shop.place("home");
    let mut listener = Listener::open(&home).unwrap();
    // The name is taken, so nobody can stand in for the kernel.
    assert!(Listener::open(&home).is_err());

    let account = Account::new(&super::account::ours().unwrap().sid).unwrap();
    let name = name_of(&account, &home);
    let tried = shop.run(&[&format!("echo ?> {name}")]);
    assert_ne!(tried.end, End::Exited(0), "{tried:?}");

    let server = thread::spawn(move || {
        let mut pipe = listener.accept().unwrap().check().unwrap();
        let mut word = [0; 5];
        pipe.read_exact(&mut word).unwrap();
        pipe.write_all(&word).unwrap();
    });
    let mut pipe = connect(&home, Duration::from_secs(5)).unwrap();
    pipe.write_all(b"hello").unwrap();
    let mut word = [0; 5];
    pipe.read_exact(&mut word).unwrap();
    assert_eq!(&word, b"hello");
    server.join().unwrap();
}

#[test]
fn a_client_that_goes_at_once_does_not_close_the_door() {
    let shop = Shop::new();
    let home = shop.place("home");
    let account = Account::new(&super::account::ours().unwrap().sid).unwrap();
    let mut listener = Listener::open(&home).unwrap();
    // It comes and goes before the kernel looks for the first time.
    let name = name_of(&account, &home);
    drop(
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(name)
            .unwrap(),
    );
    let client = thread::spawn(move || {
        let mut pipe = connect(&home, Duration::from_secs(5)).unwrap();
        pipe.write_all(b"hello").unwrap();
    });
    let mut word = [0; 5];
    let mut pipe = listener.accept().unwrap().check().unwrap();
    pipe.read_exact(&mut word).unwrap();
    assert_eq!(&word, b"hello");
    client.join().unwrap();
}

#[test]
fn nobody_answers_where_no_kernel_is() {
    let shop = Shop::new();
    let refused = connect(&shop.place("home"), Duration::from_millis(50)).unwrap_err();
    assert_eq!(refused.code(), Code::Denied);
}
