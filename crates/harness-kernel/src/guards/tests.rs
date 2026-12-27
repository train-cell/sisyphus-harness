//! The list of the commands in the sandbox, without a program.

use super::*;
use std::sync::atomic::AtomicUsize;

const SHORT: Duration = Duration::from_millis(100);

#[test]
fn the_commands_of_an_old_lease_end_and_those_of_the_next_go_on() {
    let home = tempfile::tempdir().unwrap();
    let guards = Guards::open(home.path()).unwrap();
    let old = guards.enter("run-1", 1, "worker/cmd-1").unwrap();
    let next = guards.enter("run-1", 2, "worker/cmd-2").unwrap();
    let other = guards.enter("run-2", 1, "worker/cmd-3").unwrap();
    let signs = AtomicUsize::new(0);
    let sign = || {
        signs.fetch_add(1, Ordering::Relaxed);
    };

    // It was asked to end and still runs. The answer does not say that it is gone, and it does not wait for ever.
    let began = Instant::now();
    let error = guards
        .end_commands_within(SHORT, "run-1", 1, sign)
        .unwrap_err();
    assert!(began.elapsed() >= SHORT && began.elapsed() < SANDBOX_END);
    assert_eq!(
        (error.code, error.retry),
        ("ERR_PAUSED", crate::errors::Retry::Safe)
    );
    assert!(signs.load(Ordering::Relaxed) > 1);
    assert!(old.stop.is_set() && !next.stop.is_set() && !other.stop.is_set());

    // The caller asks again, and hears it only when the command has left.
    std::thread::scope(|scope| {
        let again = scope.spawn(|| guards.end_commands("run-1", 1, || {}));
        std::thread::sleep(SHORT);
        assert!(!again.is_finished());
        drop(old);
        again.join().unwrap().unwrap();
    });

    // One more repeat, when the next worker is at work.
    guards.end_commands("run-1", 1, || {}).unwrap();
    assert!(!next.stop.is_set() && !other.stop.is_set());
}

#[test]
fn a_program_that_was_asked_for_under_an_ended_lease_does_not_begin_any_more() {
    let home = tempfile::tempdir().unwrap();
    let guards = Guards::open(home.path()).unwrap();
    // Somebody has asked, and before the program is in the list its worker is lost.
    let stops = guards.stops("run-1");
    guards.end_commands("run-1", 1, || {}).unwrap();
    let begins = |run: &str, lease| guards.enter_since(stops, run, lease, "server").unwrap();
    assert!(begins("run-1", 1).is_none());
    assert!(begins("run-1", 2).is_some());
    assert!(begins("run-2", 1).is_some());
}

#[test]
fn the_list_knows_which_effect_of_which_run_a_command_is() {
    let home = tempfile::tempdir().unwrap();
    let guards = Guards::open(home.path()).unwrap();
    let entry = guards.enter("run-1", 1, "worker/cmd-1").unwrap();
    assert!(guards.effects_running("run-1").is_empty());
    entry.is_effect("effect-1");
    assert_eq!(guards.effects_running("run-1"), ["effect-1"]);
    // Another run hears nothing about it.
    assert!(guards.effects_running("run-2").is_empty());
    drop(entry);
    assert!(guards.effects_running("run-1").is_empty());
}

/// A container is alone with those who only read, in its own project and in every folder above or below it.
#[test]
fn a_container_shares_its_project_with_nobody_who_changes_it() {
    let home = tempfile::tempdir().unwrap();
    let guards = Guards::open(home.path()).unwrap();
    let project = home.path().join("project");
    let (below, beside) = (project.join("part"), home.path().join("beside"));
    for folder in [&below, &beside] {
        std::fs::create_dir_all(folder).unwrap();
    }
    let calls = AtomicUsize::new(0);
    let enter = || {
        let call = calls.fetch_add(1, Ordering::Relaxed);
        guards.enter("run-1", 1, &format!("worker/cmd-{call}"))
    };
    // First what works already, then who comes, and whether both may work.
    for (first, second, folder, are_fine) in [
        (Hand::Container, Hand::Changes, &project, false),
        (Hand::Changes, Hand::Container, &project, false),
        (Hand::Container, Hand::Changes, &below, false),
        (Hand::ContainerThatChanges, Hand::Container, &project, false),
        (Hand::Container, Hand::ContainerThatChanges, &below, false),
        (Hand::Container, Hand::Container, &project, true),
        (Hand::Changes, Hand::Changes, &project, true),
        (Hand::Container, Hand::Changes, &beside, true),
        (Hand::Container, Hand::Reads, &project, true),
        (Hand::Reads, Hand::ContainerThatChanges, &project, true),
    ] {
        let one = enter().unwrap();
        one.works_in(&project, first).unwrap();
        // It is asked twice for each command.
        one.works_in(&project, first).unwrap();
        let two = enter().unwrap();
        let answer = two.works_in(folder, second);
        assert_eq!(answer.is_ok(), are_fine, "{first:?}, {second:?}");
        drop(one);
        two.works_in(folder, second).unwrap();
    }
}
