//! A child that answers as badly as a program can. Each one is a small shell script, because the real `web` never does this on purpose.
use desktop_core::child::{ChildError, Ending, Launch, Web};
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
        ending: Ending::default(),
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

/// Whatever a child says without being asked waits in its own pipe, and not in the memory of the window.
#[test]
fn a_child_that_never_stops_talking_has_to_wait_and_a_question_still_has_an_end() {
    let folder = tempfile::tempdir().expect("a folder");
    let count = folder.path().join("count");
    let flood = format!(
        "{START}; line=$(printf '{{\"code\":\"ABCD-2345\",\"x\":\"%03000d\"}}' 0); i=0; while :; do echo \"$line\"; i=$((i+1)); echo $i > '{}'; done",
        count.display()
    );
    let mut web = Web::start(&script(&flood), Duration::from_secs(10)).expect("a child");
    let said = || {
        std::thread::sleep(Duration::from_millis(700));
        std::fs::read_to_string(&count).unwrap_or_default()
    };
    let (before, after) = (said(), said());
    assert!(!before.is_empty());
    assert_eq!(
        before, after,
        "the child still finds somebody who takes its lines"
    );
    let begun = Instant::now();
    assert_eq!(
        web.next_code(Duration::from_secs(5)),
        Err(ChildError::Malformed)
    );
    assert!(begun.elapsed() < Duration::from_secs(5));
}

/// Nobody has to remember to end it: whatever way the window loses its child, the child hears the end of its stdin and says goodbye.
#[test]
fn a_dropped_child_ends_in_its_own_way_and_is_waited_for() {
    let folder = tempfile::tempdir().expect("a folder");
    let goodbye = folder.path().join("goodbye");
    let polite = format!(
        "{START}; while read line; do :; done; sleep 1; echo goodbye > '{}'",
        goodbye.display()
    );
    drop(Web::start(&script(&polite), Duration::from_secs(10)).expect("a child"));
    assert_eq!(
        std::fs::read_to_string(&goodbye).expect("it had its time"),
        "goodbye\n"
    );
}

/// `--check` has to end by itself, whatever the child does.
#[test]
fn a_start_is_given_up_when_its_time_is_over() {
    let mut slow = script("read line");
    slow.ending = Ending::after(Duration::from_millis(500));
    assert!(!slow.ending.has_begun());
    let begun = Instant::now();
    let start = Web::start(&slow, Duration::from_secs(60));
    assert!(matches!(start, Err(ChildError::GivenUp)));
    assert!(begun.elapsed() < Duration::from_secs(5));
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

/// The first start of a day can take a minute. Whoever presses Quit meanwhile does not wait for it, and nothing of it stays.
#[test]
fn a_start_is_given_up_when_the_person_quits_meanwhile() {
    let folder = tempfile::tempdir().expect("a folder");
    let number = folder.path().join("number");
    let slow = script(&format!("echo $$ > '{}'; read line", number.display()));
    let ending = slow.ending.clone();
    let quits = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        ending.begin();
    });
    let begun = Instant::now();
    let start = Web::start(&slow, Duration::from_secs(60));
    assert!(matches!(start, Err(ChildError::GivenUp)));
    assert!(begun.elapsed() < Duration::from_secs(5));
    quits.join().expect("the person");
    let number: i32 = std::fs::read_to_string(&number)
        .expect("its number")
        .trim()
        .parse()
        .expect("a number");
    assert!(
        nix::sys::signal::kill(nix::unistd::Pid::from_raw(number), None).is_err(),
        "the child is still there"
    );
}
