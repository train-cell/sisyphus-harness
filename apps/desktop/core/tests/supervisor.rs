//! The whole window without a window: the real `web`, a real kernel, two sessions, the acts of the menu bar, and every way to end.
mod support;

use desktop_core::child::ChildError;
use desktop_core::session::CallError;
use desktop_core::supervisor::{Supervisor, utc};
use desktop_core::tray::{Act, State, Switch};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use std::fs;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use support::{Desk, WAIT, desk, until};

fn supervisor(desk: &Desk) -> Supervisor {
    Supervisor::start(&desk.launch(), WAIT).expect("the real web answers")
}

fn agent() -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build(),
    )
}

/// Signs in as the page does, with the code of its address, and gives the status.
fn page_signs_in(address: &str) -> u16 {
    let (url, code) = address.split_once("#code=").expect("a code in the address");
    let origin = url.trim_end_matches('/');
    agent()
        .post(format!("{origin}/api/v1/auth/session"))
        .header("origin", origin)
        .header("content-type", "application/json")
        .send(format!(r#"{{"code":"{code}"}}"#))
        .expect("an answer")
        .status()
        .as_u16()
}

#[test]
fn the_page_and_the_menu_bar_have_a_session_each() {
    let desk = desk();
    let mut shell = supervisor(&desk);
    assert_ne!(
        shell.look().state,
        State::UNKNOWN,
        "the menu bar is signed in"
    );
    let address = shell.page().expect("an address for the page");
    assert_eq!(page_signs_in(&address), 201);
    // The sign-in of the page has not ended the session of the menu bar, and the code is worth nothing a second time.
    assert_ne!(shell.look().state, State::UNKNOWN);
    assert_eq!(page_signs_in(&address), 401);
    // The window can be opened as often as the person wants.
    let again = shell.page().expect("a new address");
    assert_ne!(again, address);
    assert_eq!(page_signs_in(&again), 201);
}

#[test]
fn each_switch_of_the_menu_bar_changes_the_kernel_and_the_next_look_says_so() {
    let desk = desk();
    let mut shell = supervisor(&desk);
    let first = shell.look();
    assert!(first.has_child && first.notices.is_empty());
    assert_eq!(first.state.questions, Some(0));
    assert_eq!(first.state.away, Switch::Off);
    assert_eq!(
        (first.state.growth, first.state.evolution),
        (Switch::Off, Switch::Off),
        "nobody has chosen anything in a new home"
    );
    for (act, found) in [
        (Act::Growth(false), Switch::Off),
        (Act::Growth(true), Switch::On),
        (Act::Growth(false), Switch::Off),
    ] {
        shell.act(act).expect("the kernel does it");
        assert_eq!(shell.look().state.growth, found, "{act:?}");
    }
    let growth = shell.look().state.growth;
    for (act, found) in [
        (Act::Evolution(true), Switch::On),
        (Act::Evolution(false), Switch::Off),
    ] {
        shell.act(act).expect("the kernel does it");
        let state = shell.look().state;
        assert_eq!(
            (state.evolution, state.growth),
            (found, growth),
            "{act:?} changes only its own"
        );
    }
    // On a computer that works on its battery the kernel can refuse it, and then the menu bar says off.
    match shell.act(Act::Away(true)) {
        Ok(()) => assert_eq!(shell.look().state.away, Switch::On),
        Err(CallError::Refused { .. }) => assert_eq!(shell.look().state.away, Switch::Off),
        other => panic!("{other:?}"),
    }
    shell
        .act(Act::Away(false))
        .expect("an end is always possible");
    assert_eq!(shell.look().state.away, Switch::Off);
    assert_eq!(shell.open_work(), Some(0));
}

#[test]
fn a_child_that_dies_leaves_nothing_known_and_nothing_starts_again() {
    let desk = desk();
    let mut shell = supervisor(&desk);
    let origin = shell.origin().url();
    shell.kill_child();
    assert!(until(|| !shell.has_child()));
    let look = shell.look();
    assert_eq!(look.state, State::UNKNOWN);
    assert!(!look.has_child);
    assert!(matches!(
        shell.page(),
        Err(ChildError::Io(_) | ChildError::Silent)
    ));
    assert!(shell.act(Act::Growth(true)).is_err());
    assert!(
        agent()
            .get(format!("{origin}api/v1/health"))
            .call()
            .is_err(),
        "a second one listens"
    );
}

#[test]
fn without_a_kernel_nothing_is_known_and_the_window_starts_none_itself() {
    let mut desk = desk();
    // The server finds the kernel that works, and no other one can start.
    let mut launch = desk.launch();
    launch
        .env
        .push(("HARNESS_KERNEL_BIN".into(), desk.kernel_that("exit 1")));
    let mut shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
    assert_ne!(shell.look().state, State::UNKNOWN);
    desk.kill_kernel();
    for _ in 0..3 {
        let look = shell.look();
        assert_eq!(look.state, State::UNKNOWN);
        assert!(
            look.has_child,
            "the page stays, and says itself what is missing"
        );
        assert!(!desk.has_kernel(), "a look has started a kernel");
    }
}

/// The kernels that a server of this test has started. They belong to nobody, so they end here by their numbers, also after a failure.
struct Started(std::path::PathBuf);

impl Started {
    fn numbers(&self) -> Vec<i32> {
        let list = fs::read_to_string(&self.0).unwrap_or_default();
        list.lines().filter_map(|line| line.parse().ok()).collect()
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        for number in self.numbers() {
            // intentionally ignored: it may have ended by itself
            let _ = kill(Pid::from_raw(number), Signal::SIGTERM);
        }
    }
}

#[test]
fn a_kernel_that_dies_is_started_again_by_the_server_once_and_the_menu_bar_goes_on() {
    let mut desk = desk();
    let started = Started(desk.person().join("starts"));
    let mut launch = desk.launch();
    launch
        .env
        .push(("HARNESS_KERNEL_BIN".into(), desk.counted_kernel(&started.0)));
    let mut shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
    shell
        .act(Act::Growth(true))
        .expect("the first kernel does it");
    desk.kill_kernel();
    assert!(
        until(|| shell.look().state.growth == Switch::On),
        "what the person chose stands in the home, and the new kernel reads it"
    );
    for _ in 0..3 {
        assert_eq!(shell.look().state.questions, Some(0));
    }
    assert_eq!(started.numbers().len(), 1, "one kernel for one home");
    shell.quit();
    assert!(desk.has_kernel(), "the kernel goes on without the window");
    drop(started);
    assert!(until(|| !desk.has_kernel()));
}

#[test]
fn a_home_without_a_kernel_gets_one_and_the_next_window_attaches_to_it() {
    let mut desk = desk();
    desk.kill_kernel();
    assert!(!desk.has_kernel());
    let started = Started(desk.person().join("starts"));
    let mut launch = desk.launch();
    launch
        .env
        .push(("HARNESS_KERNEL_BIN".into(), desk.counted_kernel(&started.0)));
    for _ in 0..2 {
        let mut shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
        assert_ne!(shell.look().state, State::UNKNOWN);
        shell.quit();
        assert!(desk.has_kernel(), "the kernel goes on without the window");
        assert_eq!(started.numbers().len(), 1, "one kernel for one home");
    }
    drop(started);
    assert!(until(|| !desk.has_kernel()));
}

#[test]
fn quitting_ends_the_page_and_leaves_the_kernel() {
    let desk = desk();
    let shell = supervisor(&desk);
    let origin = shell.origin().url();
    let status = shell.quit().expect("an end");
    assert_eq!(status.code(), Some(0), "it has ended by itself");
    assert!(
        agent()
            .get(format!("{origin}api/v1/health"))
            .call()
            .is_err()
    );
    assert!(desk.has_kernel());
}

const ROLE: &str = "DESKTOP_TEST_SHELL";

/// Not a test of its own: the next one starts this program once more in this role, and kills it.
#[test]
fn the_shell_that_is_killed() {
    let Some(home) = std::env::var_os(ROLE) else {
        return;
    };
    let home = std::path::PathBuf::from(home);
    let project = home.with_file_name("project");
    let launch = support::launch_in(&home, &project);
    let shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
    println!("\nORIGIN {}", shell.origin().url());
    loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

#[test]
fn a_shell_that_is_killed_leaves_no_page_behind_and_the_terminal_works_without_it() {
    let desk = desk();
    let mut killed = Command::new(std::env::current_exe().expect("this program"))
        .args(["--exact", "the_shell_that_is_killed", "--nocapture"])
        .env(ROLE, &desk.home)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("the shell");
    let origin = BufReader::new(killed.stdout.take().expect("its output"))
        .lines()
        .map_while(Result::ok)
        .find_map(|line| line.strip_prefix("ORIGIN ").map(str::to_string))
        .expect("it says its address");
    let health = format!("{origin}api/v1/health");
    assert!(agent().get(&health).call().is_ok());
    killed.kill().expect("our own child");
    killed.wait().expect("its end");
    assert!(
        until(|| agent().get(&health).call().is_err()),
        "the page is still there"
    );
    let mut again = supervisor(&desk);
    assert_ne!(again.look().state, State::UNKNOWN);
}

#[test]
fn a_time_is_written_as_the_kernel_reads_it() {
    for (seconds, text) in [
        (0, "1970-01-01T00:00:00Z"),
        (951_782_400, "2000-02-29T00:00:00Z"),
        (1_709_251_199, "2024-02-29T23:59:59Z"),
        (1_798_243_200, "2026-12-26T00:00:00Z"),
        (4_107_542_400, "2100-03-01T00:00:00Z"),
    ] {
        assert_eq!(utc(seconds), text);
    }
}

/// The menu bar asks nothing more, and the one question that the goodbye needs still has its answer.
#[test]
fn whoever_quits_waits_for_no_look() {
    let desk = desk();
    let launch = desk.launch();
    let mut shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
    assert_ne!(shell.look().state, State::UNKNOWN);
    launch.ending.begin();
    assert_eq!(shell.look().state, State::UNKNOWN);
    // On a busy computer an answer can take longer than the goodbye waits. Then nobody knows, and asking again finds it.
    assert!(until(|| shell.open_work() == Some(0)));
    assert_eq!(shell.quit().and_then(|status| status.code()), Some(0));
}
