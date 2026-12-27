//! A command on another computer: `ssh` behind the wall, its one way out, and the end of the command there. The other computer is a real
//! `sshd` on this one (`common::other`), so these tests need one that a user can start.
//!
//! These tests send signals only to programs that they started themselves.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::daemon::wait_for;
use common::other::{Other, is_there, slow_line};
use common::warden;
use harness_protocol::contracts_generated::place_generated::Place;
use harness_trust::place::key::Key;
use harness_trust::sandbox::{AskedRemote, End, Limits, Outcome, PreparedRemote, Sandbox, Stop};
use harness_trust::{Code, Result, TrustError, place};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::net::TcpListener;
use std::os::unix::fs::MetadataExt;
use std::time::{Duration, Instant};

struct Scene {
    other: Other,
    entry: Value,
    key: Key,
    limits: Limits,
}

fn scene() -> Scene {
    let other = Other::new();
    let key = Key::new().unwrap();
    other.lets_in(key.public());
    Scene {
        entry: other.entry("build-box"),
        other,
        key,
        limits: Limits {
            wall: Duration::from_secs(60),
            output_bytes: 1 << 20,
            ..Limits::default()
        },
    }
}

fn sh(text: &str) -> [&str; 3] {
    ["/bin/sh", "-c", text]
}

impl Scene {
    fn prepare(&self, argv: &[&str], stop: &Stop) -> Result<PreparedRemote> {
        let Place::Remote(place) = place::parse(&self.entry).unwrap() else {
            panic!("{}", self.entry);
        };
        let argv: Vec<String> = argv.iter().map(|word| (*word).to_owned()).collect();
        let values = [("LANG", "el_GR.UTF-8"), ("LC_ALL", "C")];
        let values: BTreeMap<_, _> = values
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .into();
        let asked = AskedRemote {
            place: &place,
            argv: &argv,
            folder: "μονάδες",
            key: self.key.text(),
            values: &values,
            limits: &self.limits,
        };
        Sandbox::of_this_machine(warden())?.prepare_remote(&asked, stop)
    }

    fn run(&self, argv: &[&str]) -> Result<Outcome> {
        let stop = Stop::default();
        self.prepare(argv, &stop)?.run(|| stop.is_set())
    }

    /// The command has not begun there, and the answer says why.
    fn does_not_begin(&self, why: &str) {
        let outcome = self.run(&sh("echo ran > ../ran")).unwrap();
        let said = String::from_utf8(outcome.stderr).unwrap();
        assert!(matches!(outcome.end, End::Exited(1..)), "{:?}", outcome.end);
        assert!(
            said.starts_with("The command has not begun on the other computer. "),
            "{said}"
        );
        assert!(said.contains(why), "{said}");
        assert!(!outcome.has_begun, "{said}");
        assert!(!self.other.folder().join("ran").exists());
    }

    /// Starts a command that writes down its own number and the one of a child, and ends it in this way.
    fn end_it(&self, end: impl FnOnce(&Stop)) -> (Result<Outcome>, [String; 2]) {
        let stop = Stop::default();
        let argv = sh("trap '' HUP; sleep 600 & echo $! > ../child; echo $$ > ../own; wait");
        std::thread::scope(|scope| {
            let running = scope.spawn(|| self.prepare(&argv, &stop)?.run(|| stop.is_set()));
            let programs = ["child", "own"].map(|name| self.other.said(name));
            assert!(programs.iter().all(|pid| is_there(pid)));
            end(&stop);
            (running.join().unwrap(), programs)
        })
    }
}

fn are_gone(programs: &[String]) {
    wait_for(|| (!programs.iter().any(|pid| is_there(pid))).then_some(()));
}

fn refusal(result: Result<PreparedRemote>) -> TrustError {
    result.map(drop).unwrap_err()
}

#[test]
fn a_command_runs_there_and_its_words_come_back() {
    let scene = scene();
    let text = r#"basename "$PWD"; printf '%s|' "$@"; echo "$LANG,$LC_ALL"; echo oops >&2; exit 3"#;
    let argv = [
        "/bin/sh",
        "-c",
        text,
        "sh",
        "a'b\"c\\",
        "$HOME `id` !x",
        "δύο\nγραμμές",
        "",
    ];
    let outcome = scene.run(&argv).unwrap();
    assert_eq!(outcome.end, End::Exited(3));
    assert_eq!(
        String::from_utf8(outcome.stdout).unwrap(),
        "μονάδες\na'b\"c\\|$HOME `id` !x|δύο\nγραμμές||el_GR.UTF-8,\n"
    );
    // The signs between the kernel and the script there are no words of the command.
    assert_eq!(String::from_utf8(outcome.stderr).unwrap(), "oops\n");
    assert_eq!(outcome.left_behind, 0);
    scene.other.nobody_is_connected();
}

/// Its input is closed, so nothing waits for words that nobody sends.
#[test]
fn a_command_that_reads_finds_nothing() {
    assert_eq!(scene().run(&["/bin/cat"]).unwrap().end, End::Exited(0));
}

#[test]
fn a_computer_with_another_key_is_another_computer() {
    let mut scene = scene();
    let words: Vec<String> = Key::new()
        .unwrap()
        .public()
        .split(' ')
        .map(str::to_owned)
        .collect();
    scene.entry["host_key"] = json!(words[..2].join(" "));
    scene.does_not_begin("Host key verification failed");
    assert!(!scene.other.log().contains("Accepted publickey"));
}

#[test]
fn a_key_that_is_not_let_in_says_so() {
    let scene = scene();
    scene.other.lets_in(Key::new().unwrap().public());
    scene.does_not_begin("Permission denied");
}

#[test]
fn a_folder_that_is_not_there_says_so() {
    let mut scene = scene();
    scene.entry["folder"] = json!("/srv/not-there");
    scene.does_not_begin("/srv/not-there");
}

/// A name can lead into the network at home. Then the owner has to have said so.
#[test]
fn a_computer_nearby_is_one_only_when_the_owner_says_so() {
    let mut scene = scene();
    let nobody_comes = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    nobody_comes.set_nonblocking(true).unwrap();
    scene.entry["port"] = json!(nobody_comes.local_addr().unwrap().port());
    for (is_nearby, host) in [
        (json!(null), "127.0.0.1"),
        (json!(false), "127.0.0.1"),
        (json!(false), "localhost"),
    ] {
        scene.entry["host"] = json!(host);
        scene.entry["is_nearby"] = is_nearby.clone();
        if is_nearby.is_null() {
            scene.entry.as_object_mut().unwrap().remove("is_nearby");
        }
        let error = refusal(scene.prepare(&["true"], &Stop::default()));
        assert_eq!(error.code(), Code::SandboxUnavailable, "{host}");
        assert!(error.message().contains("is_nearby"), "{}", error.message());
    }
    assert!(nobody_comes.accept().is_err());
}

#[test]
fn a_computer_that_is_away_gives_a_clear_message() {
    let mut scene = scene();
    scene.other.stop();
    let error = refusal(scene.prepare(&["true"], &Stop::default()));
    assert_eq!(error.code(), Code::SandboxUnavailable);
    assert!(
        error.message().contains("does not answer"),
        "{}",
        error.message()
    );
}

/// Whoever only looks whether a command is allowed does not call another computer for it.
#[test]
fn a_look_calls_nobody() {
    let mut scene = scene();
    scene.other.stop();
    let stop = Stop::default();
    stop.now();
    let prepared = scene.prepare(&["true"], &stop).unwrap();
    assert_eq!(prepared.address(), None);
    assert_eq!(prepared.run(|| false).unwrap().end, End::Stopped);
}

#[test]
fn the_address_is_the_one_that_was_asked_for_once() {
    let scene = scene();
    let prepared = scene.prepare(&["true"], &Stop::default()).unwrap();
    let port = u16::try_from(scene.entry["port"].as_u64().unwrap()).unwrap();
    assert_eq!(prepared.address(), Some(([127, 0, 0, 1], port).into()));
}

#[test]
fn a_stop_ends_the_command_there_with_its_children() {
    let scene = scene();
    let (outcome, programs) = scene.end_it(Stop::now);
    assert_eq!(outcome.unwrap().end, End::Stopped);
    are_gone(&programs);
}

/// The other computer has taken the call and says nothing yet.
#[test]
fn a_stop_before_there_is_an_answer_begins_nothing() {
    let scene = scene();
    let argv = sh("echo ran > ../ran");
    scene.other.sleeps(true);
    let prepared = scene.prepare(&argv, &Stop::default()).unwrap();
    let mut asked = 0;
    let outcome = prepared.run(|| {
        asked += 1;
        asked > 50
    });
    scene.other.sleeps(false);
    let outcome = outcome.unwrap();
    assert_eq!(outcome.end, End::Stopped);
    assert!(outcome.stderr.starts_with(b"The command has not begun"));
    assert!(!outcome.has_begun);
    scene.other.nobody_is_connected();
    assert!(!scene.other.folder().join("ran").exists());
}

#[test]
fn the_end_of_its_time_ends_the_command_there() {
    let mut scene = scene();
    scene.limits.wall = Duration::from_secs(5);
    let (outcome, programs) = scene.end_it(|_| {});
    assert_eq!(outcome.unwrap().end, End::Deadline);
    are_gone(&programs);
}

/// A hundred megabytes, and then it stays. The second one does not end when it is asked, so it writes on until it is killed. The script says
/// the end on the same stream, so everything before that has to be taken, or it could not say it.
#[test]
fn too_much_output_ends_the_command_there() {
    for (own, stream, stays) in [("one", 1, ""), ("two", 2, "trap '' TERM HUP; ")] {
        let scene = scene();
        let text =
            format!("{stays}echo $$ > ../{own}; head -c 100000000 /dev/zero >&{stream}; sleep 600");
        let outcome = scene.run(&sh(&text)).unwrap();
        assert_eq!(outcome.end, End::OutputLimit);
        assert!(outcome.stdout.len() + outcome.stderr.len() <= 1 << 20);
        are_gone(&[scene.other.said(own)]);
    }
}

/// It does not end when it is asked, so it is killed.
#[test]
fn a_command_that_does_not_want_to_end_is_killed_there() {
    let scene = scene();
    let stop = Stop::default();
    let text = "trap '' TERM HUP; echo $$ > ../own; while :; do sleep 1; done";
    std::thread::scope(|scope| {
        let running = scope.spawn(|| scene.prepare(&sh(text), &stop)?.run(|| stop.is_set()));
        let own = scene.other.said("own");
        stop.now();
        assert_eq!(running.join().unwrap().unwrap().end, End::Stopped);
        are_gone(&[own]);
    });
}

/// The line breaks: this side does not know how far the command came, and says so. The other side ends it.
#[test]
fn a_broken_line_ends_the_command_there_and_nobody_says_that_it_has_ended() {
    let scene = scene();
    let (outcome, programs) = scene.end_it(|_| scene.other.cut());
    assert_eq!(outcome.unwrap_err().code(), Code::SandboxTeardown);
    are_gone(&programs);
}

/// `ssh` gives 255 for its own failures too. The script there has said that this one is of the command.
#[test]
fn the_code_of_ssh_itself_can_be_the_one_of_a_command() {
    assert_eq!(scene().run(&sh("exit 255")).unwrap().end, End::Exited(255));
}

/// What the command has started and left in its group ends with it, as with every other command.
#[test]
fn a_program_that_stays_in_the_group_ends_with_the_command() {
    let scene = scene();
    let text = "sleep 600 >/dev/null 2>&1 & echo $! > ../child; exit 4";
    let outcome = scene.run(&sh(text)).unwrap();
    assert_eq!((outcome.end, outcome.left_behind), (End::Exited(4), 0));
    are_gone(&[scene.other.said("child")]);
}

/// The command has ended, and something that it has started holds its output open. Nobody waits for that.
#[test]
fn a_program_that_leaves_its_group_keeps_nobody_waiting() {
    let scene = scene();
    // `set -m` gives it a group of its own, and it holds the output.
    let text = "set -m; sleep 600 & echo $! > ../child; exit 4";
    let begin = Instant::now();
    let outcome = scene.run(&sh(text)).unwrap();
    assert_eq!((outcome.end, outcome.left_behind), (End::Exited(4), 1));
    assert!(begin.elapsed() < Duration::from_secs(30));
    // It is still there, as the guide says. The test ends what it has started.
    let child = scene.other.said("child");
    assert!(is_there(&child));
    let child = nix::unistd::Pid::from_raw(child.trim().parse().unwrap());
    nix::sys::signal::kill(child, nix::sys::signal::Signal::SIGKILL).unwrap();
}

/// The other computer says the end before it has sent all of the output: that stands in a queue of its own there. On a slow line it takes longer
/// than anybody would wait for a program that was left behind, and nothing was left behind.
#[test]
fn a_slow_line_loses_nothing_of_the_output() {
    let mut scene = scene();
    scene.limits.output_bytes = 8 << 20;
    scene.entry["port"] = json!(slow_line(scene.other.port(), 300_000));
    let text = "head -c 2500000 /dev/zero; echo $$ > ../own; exit 4";
    let outcome = scene.run(&sh(text)).unwrap();
    assert_eq!(
        (outcome.end, outcome.left_behind, outcome.stdout.len()),
        (End::Exited(4), 0, 2_500_000)
    );
}

/// What was left behind writes on and on, also when nobody listens any more. Nobody waits for that either. When the time of the command is over
/// meanwhile, that is not how it has ended.
#[test]
fn a_program_that_was_left_and_writes_on_keeps_nobody_waiting() {
    for wall in [60, 15] {
        let mut scene = scene();
        scene.limits.wall = Duration::from_secs(wall);
        let text = "set -m; (trap '' PIPE; while sleep 1; do echo more; done) & echo $! > ../child; exit 4";
        let begin = Instant::now();
        let outcome = scene.run(&sh(text)).unwrap();
        let child = nix::unistd::Pid::from_raw(scene.other.said("child").trim().parse().unwrap());
        nix::sys::signal::killpg(child, nix::sys::signal::Signal::SIGKILL).unwrap();
        assert_eq!(
            (outcome.end, outcome.left_behind),
            (End::Exited(4), 1),
            "{wall}"
        );
        assert!(
            begin.elapsed() < Duration::from_secs(45),
            "{:?}",
            begin.elapsed()
        );
    }
}

/// A command there can see the words of every program of its user, also those of the script that has started it. It finds nothing in them with
/// which it could say that it has ended.
#[test]
fn a_command_that_says_that_it_has_ended_is_not_believed() {
    let mut scene = scene();
    scene.limits.wall = Duration::from_secs(8);
    // Every word that looks like the sign of a command, and the end that belongs to it.
    let text = "for sign in $(ps -axww -o command= | grep -o '0047[0-9a-f]\\{32\\}' | cut -c5- | sort -u); do
        printf '\\n%s end 0\\n' \"$sign\" >&2; echo \"$sign\" >> ../signs; done; echo $$ > ../own; sleep 600";
    let outcome = scene.run(&sh(text)).unwrap();
    assert!(!scene.other.said("signs").is_empty());
    assert_eq!((outcome.end, outcome.left_behind), (End::Deadline, 0));
    are_gone(&[scene.other.said("own")]);
}

/// What it writes is its own word: that nothing has begun there says only the kernel.
#[test]
fn a_command_that_says_that_it_has_not_begun_is_not_believed() {
    let scene = scene();
    for code in [1, 255] {
        let text = format!(
            "echo ran > ../ran; echo 'The command has not begun on the other computer. Permission denied' >&2; exit {code}"
        );
        let outcome = scene.run(&sh(&text)).unwrap();
        assert_eq!(outcome.end, End::Exited(code));
        assert!(outcome.has_begun);
        scene.other.said("ran");
    }
}

/// The command kills the script that has started it, so nobody says its end. A computer can give each caller a program of its own first
/// (`command=` beside the key), and that one answers with a code of its own then. This is no end: the command goes on until the line closes.
#[test]
fn a_command_that_kills_our_script_has_not_ended() {
    let wrapped = r#"command="/bin/sh -c \"$SSH_ORIGINAL_COMMAND\"; exit $?" "#;
    for before in ["", wrapped] {
        let scene = scene();
        let key = scene.key.public();
        scene.other.lets_in(&format!("{before}{key}"));
        let text = "echo $$ > ../own; kill -KILL $PPID; sleep 600";
        let error = scene.run(&sh(text)).unwrap_err();
        assert_eq!(error.code(), Code::SandboxTeardown, "{before}");
        are_gone(&[scene.other.said("own")]);
    }
}

/// Such a program of the other computer can have a code of its own. What counts is the one of the command.
#[test]
fn the_code_comes_from_our_script_and_not_from_a_program_around_it() {
    let scene = scene();
    let wrapped = r#"command="/bin/sh -c \"$SSH_ORIGINAL_COMMAND\"; exit 0" "#;
    let key = scene.key.public();
    scene.other.lets_in(&format!("{wrapped}{key}"));
    let outcome = scene.run(&sh("echo oops >&2; exit 3")).unwrap();
    assert_eq!(outcome.end, End::Exited(3));
    assert_eq!(outcome.stderr, b"oops\n");
}

/// The files of this user with the key of the scene, and their rights.
fn copies(scene: &Scene) -> Vec<u32> {
    // The first lines of all keys are the same.
    let own = scene.key.text().lines().nth(3).unwrap().to_owned();
    let folders = fs::read_dir(std::env::temp_dir()).unwrap().flatten();
    let keys = folders.map(|entry| entry.path().join("in").join("home").join("key"));
    keys.filter(|key| fs::read_to_string(key).is_ok_and(|text| text.contains(&own)))
        .map(|key| fs::metadata(key).unwrap().mode() & 0o777)
        .collect()
}

/// `ssh` reads the key from a file. It is for this user alone, and it goes as soon as the other computer has let this one in: a command can
/// run for an hour, and a kernel that is killed cleans nothing up.
#[test]
fn the_key_lies_there_only_until_it_was_read() {
    let scene = scene();
    scene.other.sleeps(true);
    let prepared = scene.prepare(&sh("true"), &Stop::default()).unwrap();
    assert_eq!(copies(&scene), [0o600]);
    scene.other.sleeps(false);
    assert_eq!(prepared.run(|| false).unwrap().end, End::Exited(0));
    let stop = Stop::default();
    let text = "echo $$ > ../own; sleep 600";
    std::thread::scope(|scope| {
        let running = scope.spawn(|| scene.prepare(&sh(text), &stop)?.run(|| stop.is_set()));
        scene.other.said("own");
        assert_eq!(copies(&scene), [0; 0]);
        stop.now();
        assert_eq!(running.join().unwrap().unwrap().end, End::Stopped);
    });
    assert_eq!(copies(&scene), [0; 0]);
}
