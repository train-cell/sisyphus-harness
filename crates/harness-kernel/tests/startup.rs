//! Start, stop and the one-instance rule of the kernel process (decision 0002, "$APP_HOME").
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{
    Client, Home, fake, kernel_binary, mode_of, spawn, spawn_with_env, start, wait_for_socket,
};
use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn run_once(home: &Home, extra: &[&str]) -> std::process::Output {
    Command::new(kernel_binary())
        .arg("--app-home")
        .arg(home.path())
        .args(extra)
        .output()
        .expect("the kernel runs")
}

#[test]
fn version_flag_prints_the_version_and_exits_zero() {
    let output = Command::new(kernel_binary())
        .arg("--version")
        .output()
        .expect("the kernel runs");
    assert_eq!(output.status.code(), Some(0));
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains(VERSION), "stdout was {text:?}");
}

#[test]
fn without_an_app_home_the_kernel_is_a_usage_error_with_exit_two() {
    let output = Command::new(kernel_binary())
        .output()
        .expect("the kernel runs");
    assert_eq!(output.status.code(), Some(2));
}

#[test]
fn a_fresh_home_gets_private_folders_token_files_and_a_private_socket() {
    let home = Home::new();
    let mut kernel = start(&home);
    for folder in ["", "run", "state", "store", "logs", "config", "secrets"] {
        let path = home.path().join(folder);
        assert_eq!(mode_of(&path), 0o700, "mode of {}", path.display());
    }
    for file in ["owner.token", "system.token"] {
        let path = home.path().join("run").join(file);
        assert_eq!(mode_of(&path), 0o600, "mode of {}", path.display());
    }
    // It answers a moment before its mode is the last one. Nobody else can open it in that moment either.
    assert_eq!(mode_of(&home.socket()) & 0o077, 0);
    let until = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while mode_of(&home.socket()) != 0o600 {
        assert!(
            std::time::Instant::now() < until,
            "the socket never got its mode"
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(home.path().join("state").join("ledger.sqlite").is_file());
    assert_eq!(kernel.stop(), Some(0));
}

/// A home that a person made with `mkdir` is readable by others. The ledger, the store and the logs live in it.
#[test]
fn folders_that_others_may_read_become_private_at_the_start() {
    let home = Home::new();
    for folder in ["", "state", "logs"] {
        let path = home.path().join(folder);
        std::fs::create_dir_all(&path).expect("a folder");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("the mode");
    }
    let _kernel = start(&home);
    for folder in ["", "state", "logs"] {
        let path = home.path().join(folder);
        assert_eq!(mode_of(&path), 0o700, "mode of {}", path.display());
    }
}

#[test]
fn a_folder_writable_by_others_is_refused_before_anything_starts() {
    let home = Home::new();
    std::fs::create_dir_all(home.path().join("run")).expect("the run folder");
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o777))
        .expect("the mode is set");
    let output = run_once(&home, &[]);
    assert_eq!(output.status.code(), Some(3));
    let text = String::from_utf8_lossy(&output.stderr);
    assert!(text.contains("writable"), "stderr was {text:?}");
    assert!(!home.socket().exists());
}

#[test]
fn a_second_start_reports_the_running_version_and_exits_zero() {
    let home = Home::new();
    let mut first = start(&home);
    let output = run_once(&home, &[]);
    assert_eq!(
        output.status.code(),
        Some(0),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains(VERSION), "stdout was {text:?}");
    assert_eq!(first.stop(), Some(0));
}

#[test]
fn a_second_start_against_another_protocol_major_exits_four() {
    let home = Home::new();
    let _holder = fake::hold_lock_and_answer(&home, 2);
    let output = run_once(&home, &[]);
    assert_eq!(output.status.code(), Some(4));
    let text = String::from_utf8_lossy(&output.stderr);
    assert!(text.contains("protocol"), "stderr was {text:?}");
}

#[test]
fn sigterm_stops_the_kernel_cleanly_and_removes_the_socket() {
    let home = Home::new();
    let mut kernel = start(&home);
    assert_eq!(kernel.stop(), Some(0));
    assert!(
        !home.socket().exists(),
        "the socket is removed on a clean stop"
    );
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(home.lock())
        .expect("the lock file stays");
    let free = nix::fcntl::Flock::lock(lock, nix::fcntl::FlockArg::LockExclusiveNonblock);
    assert!(free.is_ok(), "the lock is released after the stop");
}

#[test]
fn a_stale_socket_file_is_replaced_when_the_lock_is_free() {
    let home = Home::new();
    std::fs::create_dir_all(home.path().join("run")).expect("the run folder");
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).ok();
    std::fs::write(home.socket(), b"left over by a crash").expect("the stale file");
    let mut kernel = spawn(&home);
    let deadline = Instant::now() + Duration::from_secs(120);
    while std::os::unix::net::UnixStream::connect(home.socket()).is_err() {
        assert!(
            Instant::now() < deadline,
            "the kernel did not replace the stale file"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(kernel.stop(), Some(0));
}

#[test]
fn an_idle_kernel_exits_by_itself_when_asked_to() {
    let home = Home::new();
    let mut child = Command::new(kernel_binary())
        .arg("--app-home")
        .arg(home.path())
        .arg("--idle-exit")
        .arg("1")
        .arg("--stop-when-stdin-closes")
        .stdin(Stdio::piped())
        .spawn()
        .expect("the kernel starts");
    // Held until the end of the test: the kernel's standard input is its lifeline, as in every test kernel.
    let _lifeline = child.stdin.take();
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Some(status) = child.try_wait().expect("the status") {
            assert_eq!(status.code(), Some(0));
            break;
        }
        assert!(Instant::now() < deadline, "the idle kernel did not exit");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!home.socket().exists());
}

/// The idle time counts from the end of the last connection, not from its beginning: a client that worked for an hour
/// and opens a new connection a moment later still finds its kernel.
#[test]
fn the_idle_time_starts_when_the_last_client_has_gone() {
    let home = Home::new();
    let mut child = Command::new(kernel_binary())
        .arg("--app-home")
        .arg(home.path())
        .args(["--idle-exit", "2", "--stop-when-stdin-closes"])
        .stdin(Stdio::piped())
        .spawn()
        .expect("the kernel starts");
    let _lifeline = child.stdin.take();
    wait_for_socket(&home.socket());
    let mut client = Client::connect(&home.socket());
    client.handshake(None);
    std::thread::sleep(Duration::from_millis(2500));
    client.call("kernel.ping", serde_json::json!({}));
    drop(client);
    std::thread::sleep(Duration::from_millis(1000));
    assert!(
        matches!(child.try_wait(), Ok(None)),
        "the kernel waits for the idle time"
    );
    let ended = Instant::now() + Duration::from_secs(120);
    while matches!(child.try_wait(), Ok(None)) {
        assert!(Instant::now() < ended, "the idle kernel did not exit");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_start_that_finds_the_lock_held_takes_it_once_the_holder_lets_go() {
    // The holder's socket closes before its lock is released, as with a dying kernel. The start sees the lock held
    // and tries the socket; the lock is freed after that. The start must take the lock, not give up.
    let home = Home::new();
    let holder = fake::hold_lock_until_a_client_tries_the_socket(&home, Duration::from_millis(200));
    let mut kernel = spawn(&home);
    holder.join().expect("the holder thread ends");
    wait_for_socket(&home.socket());
    assert!(
        matches!(kernel.child.try_wait(), Ok(None)),
        "the kernel is serving, not exited"
    );
    assert_eq!(kernel.stop(), Some(0));
}

#[test]
fn a_start_that_finds_the_lock_held_and_no_answer_exits_three_after_the_wait() {
    let home = Home::new();
    let _holder = fake::hold_lock_until_a_client_tries_the_socket(&home, Duration::from_secs(60));
    let started = Instant::now();
    let output = run_once(&home, &[]);
    assert_eq!(output.status.code(), Some(3));
    assert!(
        started.elapsed() >= Duration::from_secs(4),
        "the start waited before it gave up"
    );
}

/// The other tests run the kernel without the wait for the drive that a release build has (decision 0002, "Loss of
/// power"). This one runs it as people do: it answers, it is killed, and it starts again with what it answered.
#[test]
fn a_kernel_whose_commits_wait_for_the_drive_works_and_starts_again_after_a_kill() {
    let home = Home::new();
    let full = [("HARNESS_FULL_FLUSH", "1")];
    let add = |client: &mut Client, idea: &str| {
        let params = json!({"source_url": "https://example.com/x", "summary": idea});
        client.call("ideas.add", params)
    };
    for idea in ["πρώτη", "second"] {
        let kernel = spawn_with_env(&home, &full);
        wait_for_socket(&home.socket());
        let mut client = Client::connect(&home.socket());
        client.handshake(Some(&home.token("owner.token")));
        let added = add(&mut client, idea);
        assert!(added.get("result").is_some(), "{added}");
        // Dropping it kills it with SIGKILL.
        drop(kernel);
    }
    let _kernel = start(&home);
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("owner.token")));
    let ideas = client.call("ideas.list", json!({}));
    assert!(ideas.to_string().contains("πρώτη"), "{ideas}");
    assert!(ideas.to_string().contains("second"), "{ideas}");
}

/// A client that starts the kernel gives it a file for its last words (`packages/protocol/src/client/ensure.ts`), and on a full disk that file
/// takes a line as little as the log does. The kernel then works without both.
///
/// stands in: a full disk. The log is a folder, and nobody reads the other end of its error stream: both refuse every line.
#[test]
fn a_kernel_that_can_say_nothing_anywhere_goes_on() {
    let home = Home::new();
    let log = home.path().join("logs").join("kernel.log");
    std::fs::create_dir_all(&log).expect("a folder in the place of the log");
    let mut kernel = spawn(&home);
    drop(kernel.child.stderr.take());
    let deadline = Instant::now() + Duration::from_secs(60);
    while std::os::unix::net::UnixStream::connect(home.socket()).is_err() {
        let ended = kernel.child.try_wait().expect("its state");
        assert_eq!(ended, None, "it ended because nobody could hear it");
        assert!(Instant::now() < deadline, "no socket");
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    let answer = client.call("kernel.ping", json!({}));
    assert!(answer["result"].is_object(), "{answer}");
    drop(client);
    assert_eq!(kernel.stop(), Some(0));
    assert!(log.is_dir(), "it is still no log");
}

/// What the program of the person shows when the kernel does not start. It says which part of the home it is, and no word of a programmer.
#[test]
fn a_home_with_a_closed_part_says_which_part_it_is_and_goes_on_when_it_is_open_again() {
    let home = Home::new();
    drop(start(&home));
    let set = |place: &str, mode: u32| {
        let rights = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(home.path().join(place), rights).unwrap();
    };
    for (place, closed, open, words) in [
        (
            "run",
            0o500,
            0o700,
            "the folder run of the app home: a file or a folder is closed for this program",
        ),
        (
            "store/blobs",
            0o000,
            0o700,
            "the folder store of the app home: a file or a folder is closed for this program",
        ),
        (
            "store/store.lock",
            0o000,
            0o600,
            "the folder store of the app home: a file or a folder is closed for this program",
        ),
        (
            "state/ledger.sqlite",
            0o000,
            0o600,
            "the ledger cannot be opened: look whether state/ledger.sqlite and its folder are open for this program",
        ),
        (
            "state",
            0o000,
            0o700,
            "the ledger cannot be opened: look whether state/ledger.sqlite and its folder are open for this program",
        ),
    ] {
        set(place, closed);
        let output = run_once(&home, &[]);
        set(place, open);
        assert_eq!(output.status.code(), Some(3), "{place}");
        let text = String::from_utf8_lossy(&output.stderr);
        assert_eq!(text.trim(), format!("harness-kernel: {words}"), "{place}");
    }
    drop(start(&home));
}

/// The ledger is closed while the kernel works, or a disk comes back only for reading. Reading goes on, and a write says what is wrong.
#[test]
fn a_ledger_that_is_closed_for_writing_still_answers_and_says_why_a_write_is_refused() {
    let home = Home::new();
    drop(start(&home));
    let ledger = home.path().join("state/ledger.sqlite");
    let set = |mode| {
        std::fs::set_permissions(&ledger, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    set(0o400);
    let kernel = start(&home);
    let owner = || {
        let mut client = Client::connect(&home.socket());
        client.handshake(Some(&home.token("owner.token")));
        client
    };
    let mut asks = owner();
    let on = |value: bool| json!({"kind": "switch", "value": value});
    let wish = json!({"command_id": "cmd-1", "flag_id": "lab.one", "model_id": "*", "value": on(true),
        "default_value": on(false), "proven_benefit": false, "evidence_run_id": null});
    let refused = asks.call("flags.set", wish.clone());
    let read = asks.call("flags.list", json!({"limit": 10}));
    drop((asks, kernel));
    set(0o600);
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_FILE_CLOSED"),
        "{refused}"
    );
    let words = refused["error"]["message"].as_str().unwrap();
    assert!(words.contains("state/ledger.sqlite"), "{words}");
    assert!(!words.contains(home.path().to_str().unwrap()), "{words}");
    assert!(read.get("result").is_some(), "{read}");
    // Nothing of the refused command stayed, so the same one is done when the ledger is open again.
    let _kernel = start(&home);
    let done = owner().call("flags.set", wish);
    assert_eq!(done["result"]["flag_id"], json!("lab.one"), "{done}");
}
