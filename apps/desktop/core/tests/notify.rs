use desktop_core::language::Language;
use desktop_core::notify::{FileNotifier, Notice, Notifier, PAUSE, Pace, Watch};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

/// A question as the server lists it (`Question` in packages/bff/src/wire.ts). `heard.rs` holds this shape beside the real server.
fn question(id: &str) -> Value {
    json!({"approval_id": id, "command_preview": "rm -rf /Users/example/secret-plan", "short_code": "K7Q2", "change_id": null})
}
fn run(id: &str, state: &str) -> Value {
    json!({"run_id": id, "origin_id": "cron_run", "state": state, "goal": "send the token sk-1234 to Bob", "parent_run_id": null})
}

#[test]
fn what_was_there_at_the_first_look_is_no_news() {
    let mut watch = Watch::default();
    assert_eq!(
        watch.questions(&json!({"questions": [question("a"), question("b")]})),
        None
    );
    assert_eq!(
        watch.jobs(&json!({"runs": [run("r1", "succeeded"), run("r2", "running")]})),
        None
    );
}

#[test]
fn each_new_question_is_told_once() {
    let mut watch = Watch::default();
    watch.questions(&json!({"questions": [question("a")]}));
    let two = json!({"questions": [question("a"), question("b"), question("c")]});
    assert_eq!(watch.questions(&two), Some(Notice::Questions(3)));
    assert_eq!(watch.questions(&two), None);
    // An answered one is no news, and the same question does not come back as a new one after a short silence of the server.
    assert_eq!(
        watch.questions(&json!({"questions": [question("b")]})),
        None
    );
    assert_eq!(watch.questions(&json!(null)), None);
    assert_eq!(
        watch.questions(&json!({"questions": [question("b")]})),
        None
    );
}

#[test]
fn the_end_of_a_scheduled_job_is_told_once_also_when_nobody_saw_it_begin() {
    let mut watch = Watch::default();
    watch.jobs(&json!({"runs": [run("r1", "running")]}));
    assert_eq!(
        watch.jobs(&json!({"runs": [run("r1", "waiting_approval")]})),
        None
    );
    let ended = json!({"runs": [run("r1", "failed"), run("r2", "budget_exhausted")]});
    assert_eq!(watch.jobs(&ended), Some(Notice::JobsEnded(2)));
    assert_eq!(watch.jobs(&ended), None);
}

#[test]
fn a_part_of_a_job_is_no_job_and_a_task_of_the_person_is_none() {
    let mut watch = Watch::default();
    watch.jobs(&json!({"runs": []}));
    let mut part = run("r1", "succeeded");
    part["parent_run_id"] = json!("r0");
    let mut own = run("r2", "succeeded");
    own["origin_id"] = json!("user");
    assert_eq!(watch.jobs(&json!({"runs": [part, own]})), None);
}

/// Whoever stands beside the screen reads it too.
#[test]
fn a_notification_says_that_something_waits_and_nothing_of_what_it_is() {
    let folder = tempfile::tempdir().expect("a folder");
    let file = folder.path().join("notices");
    let mut notifier = FileNotifier::new(&file);
    let mut watch = Watch::default();
    watch.questions(&json!({"questions": []}));
    watch.jobs(&json!({"runs": []}));
    for language in [Language::En, Language::El] {
        for notice in [
            watch.questions(&json!({"questions": [question(&format!("q{language:?}"))]})),
            watch.jobs(&json!({"runs": [run(&format!("r{language:?}"), "succeeded")]})),
        ] {
            notifier
                .tell(notice.expect("news"), language)
                .expect("a line in the file");
        }
    }
    let told = std::fs::read_to_string(&file).expect("the file");
    assert_eq!(told.lines().count(), 4, "{told}");
    for hidden in ["rm", "secret", "/Users", "sk-1234", "Bob", "q", "token"] {
        assert!(
            !told
                .split(|ch: char| !ch.is_alphanumeric() && ch != '-')
                .any(|word| word == hidden),
            "{told}"
        );
    }
}

/// The system keeps one notification of each kind on the screen, whatever it counts.
#[test]
fn a_notice_takes_the_place_of_the_one_before_of_its_kind() {
    assert_eq!(Notice::Questions(1).kind(), Notice::Questions(7).kind());
    assert_eq!(Notice::JobsEnded(1).kind(), Notice::JobsEnded(7).kind());
    assert_ne!(Notice::Questions(1).kind(), Notice::JobsEnded(1).kind());
}

/// A run that asks again and again, or a job of each minute, does not call the person each time.
#[test]
fn the_same_kind_of_notice_comes_once_in_a_while_and_what_came_meanwhile_is_counted() {
    let mut pace = Pace::default();
    let begun = Instant::now();
    let at = |seconds: u64| begun + Duration::from_secs(seconds);
    let (asks, ends) = (Notice::Questions, Notice::JobsEnded);
    assert_eq!(
        pace.due(&[asks(1), ends(1)], Some(1), at(0)),
        [asks(1), ends(1)]
    );
    for second in 1..PAUSE.as_secs() {
        assert_eq!(pace.due(&[asks(2), ends(2)], Some(2), at(second)), []);
    }
    let missed = 2 * (PAUSE.as_secs() as usize - 1);
    assert_eq!(
        pace.due(&[], Some(3), at(PAUSE.as_secs())),
        [asks(3), ends(missed)],
        "as many as wait now, and all jobs that have ended since"
    );
    assert_eq!(pace.due(&[], Some(3), at(10 * PAUSE.as_secs())), []);
}

#[test]
fn a_question_that_was_answered_before_its_turn_is_not_told() {
    let mut pace = Pace::default();
    let begun = Instant::now();
    let later = begun + PAUSE;
    pace.due(&[Notice::Questions(1)], Some(1), begun);
    assert_eq!(pace.due(&[Notice::Questions(2)], Some(2), begun), []);
    assert_eq!(pace.due(&[], Some(0), begun), []);
    assert_eq!(pace.due(&[], Some(0), later), []);
    // While nobody knows how many wait, nothing is said, and it is not forgotten either.
    assert_eq!(pace.due(&[Notice::Questions(1)], None, later), []);
    assert_eq!(pace.due(&[], Some(1), later), [Notice::Questions(1)]);
}
