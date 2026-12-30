//! Locks: one holder for each artifact, project and local resource (plan §10.6, H9 and Appendix B).
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::Home;
use harness_guards::Code;
use harness_guards::locks::{Kind, LockName, Locks, Request};
use proptest::prelude::*;
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// Long enough for a busy machine. A test that waits so long has failed.
const LONG: Duration = Duration::from_secs(60);
const NONE: Duration = Duration::ZERO;

fn lock(kind: Kind, name: &str) -> LockName {
    LockName::new(kind, name).unwrap()
}

fn ask<'a>(names: &'a [LockName], owner: &'a str, wait: Duration) -> Request<'a> {
    Request {
        names,
        already_held: &[],
        owner,
        wait,
        give_up: &|| false,
    }
}

#[test]
fn a_lock_has_one_holder_and_says_who() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let skill = [lock(Kind::Artifact, "skill-δοκιμή")];
    let held = locks.acquire(&ask(&skill, "evolve", NONE)).unwrap();
    assert_eq!(held.names(), skill);
    let refused = locks.acquire(&ask(&skill, "other", NONE)).unwrap_err();
    assert_eq!(refused.code(), Code::Locked);
    assert!(refused.message().contains("evolve"), "{refused}");
    // Another artifact, and a project with the same name, are other things.
    locks
        .acquire(&ask(&[lock(Kind::Artifact, "b")], "other", NONE))
        .unwrap();
    locks
        .acquire(&ask(&[lock(Kind::Project, "skill-δοκιμή")], "other", NONE))
        .unwrap();
    drop(held);
    locks.acquire(&ask(&skill, "other", NONE)).unwrap();
}

/// On the usual macOS disk these are one folder, so they are one lock.
#[test]
fn names_that_are_one_folder_are_one_lock() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    for (one, two) in [
        ("Skill", "skill"),
        ("ΣΊΣΥΦΟΣ", "σίσυφος"),
        ("caf\u{e9}", "cafe\u{301}"),
        ("stra\u{df}e", "STRASSE"),
        ("\u{17f}kill", "skill"),
    ] {
        let held = locks
            .acquire(&ask(&[lock(Kind::Artifact, one)], "a", NONE))
            .unwrap();
        let error = locks
            .acquire(&ask(&[lock(Kind::Artifact, two)], "b", NONE))
            .unwrap_err();
        assert_eq!(error.code(), Code::Locked, "{one} {two}");
        drop(held);
    }
}

#[test]
fn waiting_ends_with_the_lock_or_with_its_limit() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let name = [lock(Kind::Resource, "gpu")];
    let held = locks.acquire(&ask(&name, "a", NONE)).unwrap();
    let begin = Instant::now();
    let limit = Duration::from_millis(200);
    let error = locks.acquire(&ask(&name, "b", limit)).unwrap_err();
    assert_eq!(error.code(), Code::Locked);
    assert!(begin.elapsed() >= limit);
    std::thread::scope(|scope| {
        let waiting = scope.spawn(|| locks.acquire(&ask(&name, "b", LONG)).unwrap());
        std::thread::sleep(Duration::from_millis(100));
        drop(held);
        waiting.join().unwrap();
    });
    // The caller can end the waiting, for example because the program stops.
    let held = locks.acquire(&ask(&name, "c", NONE)).unwrap();
    let mut request = ask(&name, "b", LONG);
    request.give_up = &|| true;
    let begin = Instant::now();
    assert_eq!(locks.acquire(&request).unwrap_err().code(), Code::Locked);
    assert!(begin.elapsed() < LONG);
    drop(held);
    // Nobody may ask to wait for hours.
    let error = locks
        .acquire(&ask(&name, "b", Duration::from_secs(3600)))
        .unwrap_err();
    assert_eq!(error.code(), Code::InvalidInput);
}

#[test]
fn of_several_locks_all_are_taken_or_none() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let held = locks
        .acquire(&ask(&[lock(Kind::Resource, "z")], "a", NONE))
        .unwrap();
    let both = [lock(Kind::Resource, "z"), lock(Kind::Artifact, "x")];
    assert_eq!(
        locks.acquire(&ask(&both, "b", NONE)).unwrap_err().code(),
        Code::Locked
    );
    // The first of the two was let go again.
    locks
        .acquire(&ask(&[lock(Kind::Artifact, "x")], "c", NONE))
        .unwrap();
    drop(held);
    locks.acquire(&ask(&both, "b", NONE)).unwrap();
}

#[test]
fn whoever_holds_one_can_only_go_up_in_the_order() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let first = [lock(Kind::Artifact, "m")];
    let held = locks.acquire(&ask(&first, "a", NONE)).unwrap();
    for (kind, name, is_right) in [
        (Kind::Project, "z", false),
        (Kind::Artifact, "a", false),
        // The same one again would wait for itself.
        (Kind::Artifact, "M", false),
        (Kind::Artifact, "n", true),
        (Kind::Resource, "a", true),
    ] {
        let names = [lock(kind, name)];
        let request = Request {
            names: &names,
            already_held: held.names(),
            owner: "a",
            wait: NONE,
            give_up: &|| false,
        };
        let answer = locks.acquire(&request);
        if is_right {
            answer.unwrap();
        } else {
            assert_eq!(
                answer.unwrap_err().code(),
                Code::LockOrder,
                "{kind:?} {name}"
            );
        }
    }
    // Of several the last one counts, in whichever order they are named: one between the first and the last could be held by
    // somebody who waits for the last.
    let mut several = [lock(Kind::Project, "a"), lock(Kind::Resource, "z")];
    for _ in 0..2 {
        several.reverse();
        let request = Request {
            names: &[lock(Kind::Artifact, "b")],
            already_held: &several,
            owner: "a",
            wait: NONE,
            give_up: &|| false,
        };
        let refused = locks.acquire(&request).unwrap_err();
        assert_eq!(refused.code(), Code::LockOrder);
    }
}

#[test]
fn a_request_without_a_name_or_an_owner_is_refused() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let one = [lock(Kind::Artifact, "a")];
    assert_eq!(
        locks.acquire(&ask(&[], "a", NONE)).unwrap_err().code(),
        Code::InvalidInput
    );
    for owner in ["", "two\nlines", &"x".repeat(200)] {
        assert_eq!(
            locks.acquire(&ask(&one, owner, NONE)).unwrap_err().code(),
            Code::InvalidInput
        );
    }
    for name in ["", "a\0b", &"x".repeat(300)] {
        assert_eq!(
            LockName::new(Kind::Project, name).unwrap_err().code(),
            Code::InvalidInput
        );
    }
    let many: Vec<LockName> = (0..33)
        .map(|n| lock(Kind::Resource, &n.to_string()))
        .collect();
    let longest = "ω".repeat(128);
    assert_eq!(
        locks.acquire(&ask(&many, "a", NONE)).unwrap_err().code(),
        Code::InvalidInput
    );
    drop(locks.acquire(&ask(&many[..32], &longest, NONE)).unwrap());
    // A name never becomes a path.
    let odd = [lock(Kind::Project, "../../../../tmp/x")];
    locks.acquire(&ask(&odd, "a", NONE)).unwrap();
    for entry in fs::read_dir(home.path().join("run/locks")).unwrap() {
        let mode = entry.unwrap().metadata().unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

/// Whoever deletes the file of a lock must not make room for a second holder.
#[test]
fn a_lock_file_that_is_replaced_does_not_give_two_holders() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let name = [lock(Kind::Artifact, "a")];
    let held = locks.acquire(&ask(&name, "a", NONE)).unwrap();
    let folder = home.path().join("run/locks");
    let file = fs::read_dir(&folder)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let elsewhere = home.path().join("elsewhere");
    fs::rename(&file, &elsewhere).unwrap();
    // Nobody can stop a second one now, but the first one learns that its lock is worth nothing.
    assert!(!held.is_valid());
    drop(held);
    // A link in this place is refused, whatever it points to.
    symlink(&elsewhere, &file).unwrap();
    assert_eq!(
        locks.acquire(&ask(&name, "b", NONE)).unwrap_err().code(),
        Code::Internal
    );
}

/// The part of the test below that runs in a second process. Started as a test by itself it has nothing to do.
#[test]
fn the_holder_that_is_killed() {
    let Ok(folder) = std::env::var("GUARDS_TEST_HOLD") else {
        return;
    };
    let locks = Locks::open(folder.as_ref()).unwrap();
    let names = [lock(Kind::Artifact, "a"), lock(Kind::Project, "p")];
    let held = locks.acquire(&ask(&names, "the victim", NONE)).unwrap();
    println!("\nholding");
    std::thread::sleep(LONG);
    drop(held);
}

#[test]
fn a_holder_that_is_killed_loses_its_locks_at_once() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let mut victim = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "the_holder_that_is_killed", "--nocapture"])
        .env("GUARDS_TEST_HOLD", home.path())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = BufReader::new(victim.stdout.take().unwrap());
    assert!(out.lines().any(|line| line.unwrap() == "holding"));
    let names = [lock(Kind::Artifact, "a")];
    let error = locks.acquire(&ask(&names, "next", NONE)).unwrap_err();
    assert!(error.message().contains("the victim"), "{error}");
    // `kill` of the standard library is SIGKILL: the victim has no moment to clean up.
    victim.kill().unwrap();
    victim.wait().unwrap();
    locks.acquire(&ask(&names, "next", NONE)).unwrap();
}

#[test]
fn many_threads_never_hold_one_lock_together() {
    let home = Home::new();
    let locks = Locks::open(home.path()).unwrap();
    let name = [lock(Kind::Artifact, "a")];
    let (inside, rounds) = (AtomicUsize::new(0), AtomicUsize::new(0));
    std::thread::scope(|scope| {
        for number in 0..12 {
            let (locks, name, inside, rounds) = (&locks, &name, &inside, &rounds);
            scope.spawn(move || {
                let owner = format!("thread {number}");
                for _ in 0..10 {
                    let held = locks.acquire(&ask(name, &owner, LONG)).unwrap();
                    assert_eq!(inside.fetch_add(1, Ordering::SeqCst), 0);
                    std::thread::yield_now();
                    inside.fetch_sub(1, Ordering::SeqCst);
                    rounds.fetch_add(1, Ordering::SeqCst);
                    drop(held);
                }
            });
        }
    });
    assert_eq!(rounds.load(Ordering::SeqCst), 120);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]

    /// Whatever sets of locks threads want, and in whatever order they name them, everybody gets through.
    #[test]
    fn no_order_of_names_makes_two_wait_for_each_other(
        wishes in prop::collection::vec(prop::collection::vec((0..3_usize, 0..3_usize), 1..5), 2..6)
    ) {
        let home = Home::new();
        let locks = Locks::open(home.path()).unwrap();
        let kinds = [Kind::Resource, Kind::Artifact, Kind::Project];
        std::thread::scope(|scope| {
            for wish in &wishes {
                let locks = &locks;
                scope.spawn(move || {
                    let names: Vec<_> = wish
                        .iter()
                        .map(|(kind, name)| lock(kinds[*kind], ["a", "b", "c"][*name]))
                        .collect();
                    for _ in 0..5 {
                        locks.acquire(&ask(&names, "x", LONG)).unwrap();
                    }
                });
            }
        });
    }
}
