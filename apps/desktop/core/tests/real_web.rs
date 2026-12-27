//! The real `web` command of this checkout, started the way the window starts it. Needs HARNESS_KERNEL_BIN.
use desktop_core::child::{ChildError, Web};
use desktop_core::refusal::{Reason, of_child};
use std::fs;
use std::os::unix::fs::PermissionsExt;

mod support;
use support::{KEEPS_NO_CODE, WAIT, desk};

fn agent() -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build(),
    )
}

fn sign_in(url: &str, code: &str) -> u16 {
    let origin = url.trim_end_matches('/');
    let body = format!(r#"{{"code":"{code}"}}"#);
    agent()
        .post(&format!("{origin}/api/v1/auth/session"))
        .header("origin", origin)
        .header("content-type", "application/json")
        .send(body)
        .expect("the page answers")
        .status()
        .as_u16()
}

fn health(url: &str) -> u16 {
    agent()
        .get(&format!("{}/api/v1/health", url.trim_end_matches('/')))
        .call()
        .expect("the page answers")
        .status()
        .as_u16()
}

#[test]
fn the_real_web_answers_its_address_and_a_code_and_the_code_signs_the_page_in() {
    let desk = desk();
    let web = Web::start(&desk.launch(), WAIT).expect("the real web answers its first line");
    let start = web.start_line().clone();
    let url = start.origin.url();
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    let code = start.code.expect("the answer carries the code of the page");
    assert_eq!(code.len(), 9, "{code}");
    assert_eq!(sign_in(&url, &code), 201);
    assert_eq!(health(&url), 200);
}

#[test]
fn each_line_on_stdin_gives_one_more_code_and_the_older_code_stops_working() {
    let desk = desk();
    let mut web = Web::start(&desk.launch(), WAIT).expect("the real web answers its first line");
    let url = web.start_line().origin.url();
    let first = web.start_line().code.clone().expect("the code of the page");
    let second = web
        .next_code(WAIT)
        .expect("a second code for a second line on stdin");
    assert_ne!(first, second);
    assert_eq!(sign_in(&url, &second), 201);
    assert_eq!(sign_in(&url, &first), 401);
}

#[test]
fn closing_its_stdin_ends_the_real_web_by_itself_with_status_zero() {
    let desk = desk();
    let mut launch = desk.launch();
    // As a person has it: the first end in a new home writes the compiled code.
    launch.env.retain(|(name, _)| name != KEEPS_NO_CODE);
    let mut web = Web::start(&launch, WAIT).expect("the real web answers its first line");
    web.close_stdin();
    let status = web.wait(WAIT).expect("the web ends after its stdin closed");
    assert_eq!(status.code(), Some(0));
    assert!(desk.home.join("cache/code").is_dir(), "it kept its code");
}

#[test]
fn a_killed_real_web_is_seen_as_ended_and_answers_no_more() {
    let desk = desk();
    let mut web = Web::start(&desk.launch(), WAIT).expect("the real web answers its first line");
    let url = web.start_line().origin.url();
    web.kill()
        .expect("the web is our own child and can be killed");
    let status = web.wait(WAIT).expect("the killed web is seen as ended");
    assert!(!status.success());
    assert!(
        agent().get(&format!("{url}api/v1/health")).call().is_err(),
        "a killed web still answers"
    );
}

#[test]
fn the_real_web_ends_in_its_own_way_and_not_by_a_signal() {
    let desk = desk();
    let mut web = Web::start(&desk.launch(), WAIT).expect("the real web answers its first line");
    assert_eq!(web.end().and_then(|status| status.code()), Some(0));
}

#[test]
fn a_home_that_anyone_else_can_write_is_refused_and_the_refusal_names_the_home() {
    let mut desk = desk();
    desk.kill_kernel();
    fs::set_permissions(&desk.home, fs::Permissions::from_mode(0o777))
        .expect("a home that others can write");
    let error = match Web::start(&desk.launch(), WAIT) {
        Ok(_) => panic!("the real web started with a home that others can write"),
        Err(error) => error,
    };
    assert!(
        matches!(&error, ChildError::Refused { code, exit_code: 6 } if code == "ERR_KERNEL_START"),
        "{error:?}"
    );
    assert_eq!(of_child(&error, &desk.home), Reason::HomeOfOthers);
}
