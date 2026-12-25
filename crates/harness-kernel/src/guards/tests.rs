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
