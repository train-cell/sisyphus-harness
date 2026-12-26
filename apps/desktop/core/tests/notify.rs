use desktop_core::language::Language;
use desktop_core::notify::{FileNotifier, Notice, Notifier, Watch, words};
use serde_json::{Value, json};

fn question(id: &str) -> Value {
    json!({"approval": {"approval_id": id, "command_preview": "rm -rf /Users/example/secret-plan"}})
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
                .tell(&words(notice.expect("news"), language))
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
