//! A child that answers as badly as a program can. Each one is a small shell script, because the real `web` never does this on purpose.
use desktop_core::child::{ChildError, Launch, Web};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const START: &str = r#"echo '{"url":"http://127.0.0.1:8123/","code":"ABCD-2345"}'"#;

/// stands in: a broken `web`
fn script(text: &str) -> Launch {
    Launch {
        program: PathBuf::from("/bin/sh"),
        args: vec!["-c".into(), text.into()],
        cwd: PathBuf::from("/"),
        env: Vec::new(),
    }
}

fn refused(text: &str) -> ChildError {
    match Web::start(&script(text), Duration::from_secs(10)) {
        Ok(_) => panic!("it was taken: {text}"),
        Err(error) => error,
    }
}

#[test]
fn a_line_that_never_ends_is_refused_long_before_the_memory_is_full() {
    let begun = Instant::now();
    assert_eq!(refused("exec cat /dev/zero"), ChildError::TooLong);
    assert_eq!(refused("yes | tr -d '\\n'"), ChildError::TooLong);
    // Two endless programs, and each of them hears the end of its output.
    assert!(begun.elapsed() < Duration::from_secs(30));
}

#[test]
fn what_says_nothing_or_ends_at_once_is_silent() {
    assert_eq!(refused("exit 0"), ChildError::Silent);
    let hangs = Web::start(&script("exec sleep 600"), Duration::from_millis(300));
    assert!(matches!(hangs, Err(ChildError::Silent)));
}

#[test]
fn bytes_that_are_no_text_are_refused() {
    assert_eq!(refused(r"printf '\377\376\n'"), ChildError::Malformed);
}

#[test]
fn a_program_that_is_not_there_is_said() {
    let mut gone = script("");
    gone.program = PathBuf::from("/no/such/program");
    assert!(matches!(
        Web::start(&gone, Duration::from_secs(5)),
        Err(ChildError::Io(_))
    ));
}

#[test]
fn an_answer_that_came_too_late_is_not_taken_for_the_next_one() {
    let late = format!(
        "{START}; read a; sleep 1; echo '{{\"code\":\"LATE-0001\"}}'; read b; echo '{{\"code\":\"GOOD-0002\"}}'; read c"
    );
    let mut web = Web::start(&script(&late), Duration::from_secs(10)).expect("a child");
    assert_eq!(
        web.next_code(Duration::from_millis(200)),
        Err(ChildError::Silent)
    );
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(
        web.next_code(Duration::from_secs(10)).as_deref(),
        Ok("GOOD-0002")
    );
}

/// It hears neither the end of its stdin nor the signal, so it gets the hard one, and nobody waits for ever.
#[test]
fn a_child_that_will_not_end_is_ended() {
    let deaf = format!("trap '' TERM; {START}; while :; do sleep 1; done");
    let mut web = Web::start(&script(&deaf), Duration::from_secs(10)).expect("a child");
    let begun = Instant::now();
    let status = web.end().expect("its end");
    assert!(!status.success());
    assert!(begun.elapsed() < Duration::from_secs(20));
    assert!(!web.is_running());
}
