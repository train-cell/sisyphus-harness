//! What a kill means for whoever waits for a program about code (plan §6.3, §7.5): the answer comes at once, and nothing begins again.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::code::{code_project, killed, open, programs_with};
use common::machine::{run_in, start_calm, start_with_code_program};
use common::sandbox::RUN;
use serde_json::{Value, json};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Calls a method on a connection of its own.
fn asking(home: &Home, method: &'static str, wish: Value) -> JoinHandle<Value> {
    let mut other = home.system();
    other.wait_up_to(Duration::from_secs(150));
    std::thread::spawn(move || other.call(method, wish))
}

/// Waits until so many programs have this word in their command line.
fn wait_for(word: &str, is_enough: impl Fn(usize) -> bool) {
    let begin = Instant::now();
    while !is_enough(programs_with(word)) {
        let count = programs_with(word);
        assert!(begin.elapsed() < Duration::from_secs(60), "{word}: {count}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A script that ignores the request to end, and a word that stands in its command line only after it has begun to do so.
fn stubborn(name: &str) -> (String, String) {
    let own = format!("{name}-{}", std::process::id());
    let work = "while :; do sleep 0.1; done";
    let script =
        format!("trap '' TERM; first=stub; exec /bin/sh -c \": ${{first}}born-{own}; {work}\"");
    (script, format!("stubborn-{own}"))
}

#[test]
fn a_kill_in_the_middle_of_a_question_starts_nothing_again() {
    let home = Home::new();
    // The program takes the question and never answers.
    let _kernel = start_with_code_program(&home, "while read -r question; do sleep 1000; done");
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let program = home.marker("bin/harness-code");
    let program = program.to_str().unwrap();
    for round in 0..3 {
        let question = asking(&home, "codeidx.build_graph", json!({"run_id": RUN}));
        wait_for(program, |count| count > 0);
        assert_eq!(killed(&mut system, &format!("kill-{round}")), json!(1));
        let answer = question.join().unwrap();
        assert_eq!(
            answer["error"]["data"]["code"], "ERR_CODE_STOPPED",
            "{answer}"
        );
        assert_eq!(answer["error"]["data"]["retry"], "never", "{answer}");
        // The answer can come before the program is gone. With a new one the number would never come to nothing.
        wait_for(program, |count| count == 0);
        std::thread::sleep(Duration::from_millis(200));
        // The run has the program on its list until it is sure that nobody of it is left. On a busy computer that takes longer.
        let begin = Instant::now();
        for look in 0.. {
            assert_eq!(programs_with(program), 0, "it began again");
            if killed(&mut system, &format!("left-{round}-{look}")) == json!(0) {
                break;
            }
            assert!(begin.elapsed() < Duration::from_secs(60), "it never ends");
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(programs_with(program), 0);
    }
}

/// On a busy machine it takes long until it is sure that nobody of a killed program is left. Here it takes long because the program does not
/// want to end.
#[test]
fn whoever_waits_hears_of_a_kill_before_the_program_is_gone() {
    let home = Home::new();
    let (script, word) = stubborn("asked");
    let _kernel = start_with_code_program(&home, &script);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let graph = || asking(&home, "codeidx.build_graph", json!({"run_id": RUN}));
    let waiting = [graph(), graph(), graph()];
    wait_for(&word, |count| count > 0);
    assert_eq!(killed(&mut system, "first"), json!(1));
    for one in waiting {
        let answer = one.join().unwrap();
        assert_eq!(
            answer["error"]["data"]["code"], "ERR_CODE_STOPPED",
            "{answer}"
        );
    }
    assert!(programs_with(&word) > 0, "it was gone before the answer");
    // A question after the kill is for a new program, and not for the one that is ending.
    let refusal = r#"{"error":{"code":"ERR_CODE_INDEX","message":"new"}}"#;
    let next = format!("#!/bin/sh\nread -r question; echo '{refusal}'; cat\n");
    std::fs::write(home.marker("bin/harness-code"), next).unwrap();
    let answer = graph().join().unwrap();
    assert_eq!(answer["error"]["message"], "new", "{answer}");
}

#[test]
fn whoever_listens_to_a_server_hears_of_a_kill_before_it_is_gone() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let (script, word) = stubborn("heard");
    let own =
        json!({"language": "stubborn", "argv": ["/bin/sh", "-c", script], "idle_seconds": 60});
    let settings = json!({"trusted": [root], "servers": [own]});
    home.config("code.json", &settings.to_string());
    let server = open(&mut system, RUN, "stubborn");
    let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 30_000});
    let listening = asking(&home, "codeidx.talk_server", wish);
    wait_for(&word, |count| count > 0);
    assert_eq!(killed(&mut system, "one"), json!(1));
    let answer = listening.join().unwrap();
    assert!(programs_with(&word) > 0, "it was gone before the answer");
    assert_eq!(answer["result"]["has_ended"], json!(true), "{answer}");
    let why = answer["result"]["why"].as_str().unwrap();
    assert!(why.contains("ERR_CODE_STOPPED"), "{why}");
    // Words for it are not taken as if somebody would still read them.
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": "0a"});
    let late = system.call("codeidx.talk_server", wish);
    assert_eq!(late["error"]["data"]["code"], "ERR_CODE_STOPPED", "{late}");
}
