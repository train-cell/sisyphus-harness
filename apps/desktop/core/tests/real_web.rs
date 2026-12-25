//! The real `web` command of this checkout, started the way the window starts it. Needs HARNESS_KERNEL_BIN.
use desktop_core::child::{ChildError, Launch, Web};
use desktop_core::refusal::{Reason, reason};
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(60);

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("the repository root")
}

fn fresh_home(root: &Path) -> (PathBuf, PathBuf) {
    let home = root.join("home");
    let project = root.join("project");
    fs::create_dir(&home).expect("a home");
    fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).expect("a private home");
    fs::create_dir(&project).expect("a project");
    (home, project)
}

fn launch(home: &Path, project: &Path) -> Launch {
    assert!(
        std::env::var_os("HARNESS_KERNEL_BIN").is_some(),
        "HARNESS_KERNEL_BIN must name the kernel of this checkout"
    );
    Launch {
        program: PathBuf::from(std::env::var_os("NODE").unwrap_or_else(|| OsString::from("node"))),
        args: [
            repo_root().join("packages/cli/src/bin.ts").into_os_string(),
            "web".into(),
            "--port".into(),
            "0".into(),
            "--json".into(),
            "--print-code".into(),
            "--stop-when-stdin-closes".into(),
        ]
        .to_vec(),
        cwd: project.to_path_buf(),
        env: vec![(OsString::from("APP_HOME"), home.as_os_str().to_owned())],
    }
}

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
    let root = tempfile::tempdir().expect("a folder");
    let (home, project) = fresh_home(root.path());
    let web =
        Web::start(&launch(&home, &project), WAIT).expect("the real web answers its first line");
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
    let root = tempfile::tempdir().expect("a folder");
    let (home, project) = fresh_home(root.path());
    let mut web =
        Web::start(&launch(&home, &project), WAIT).expect("the real web answers its first line");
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
    let root = tempfile::tempdir().expect("a folder");
    let (home, project) = fresh_home(root.path());
    let mut web =
        Web::start(&launch(&home, &project), WAIT).expect("the real web answers its first line");
    web.close_stdin();
    let status = web.wait(WAIT).expect("the web ends after its stdin closed");
    assert_eq!(status.code(), Some(0));
}

#[test]
fn a_killed_real_web_is_seen_as_ended_and_answers_no_more() {
    let root = tempfile::tempdir().expect("a folder");
    let (home, project) = fresh_home(root.path());
    let mut web =
        Web::start(&launch(&home, &project), WAIT).expect("the real web answers its first line");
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
fn a_home_that_anyone_else_can_write_is_refused_and_the_refusal_has_words() {
    let root = tempfile::tempdir().expect("a folder");
    let (home, project) = fresh_home(root.path());
    fs::set_permissions(&home, fs::Permissions::from_mode(0o777))
        .expect("a home that others can write");
    let error = match Web::start(&launch(&home, &project), WAIT) {
        Ok(_) => panic!("the real web started with a home that others can write"),
        Err(error) => error,
    };
    match error {
        ChildError::Refused { code, exit_code } => {
            assert_eq!(code, "ERR_KERNEL_START");
            assert_eq!(exit_code, 6);
            assert_eq!(reason(exit_code, Some(&code)), Reason::NoEngine);
        }
        other => panic!("expected the refusal of the web, got {other:?}"),
    }
}
