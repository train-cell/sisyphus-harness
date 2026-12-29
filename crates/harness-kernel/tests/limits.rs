//! Limits of the socket server (decision 0002, brief): an answer too large to send is kept as a blob and
//! refused with its digest; a 65th client is refused; a client that sends nothing cannot block the others; a
//! socket path too long for the system is refused at start.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, kernel_binary, spawn_by, start, wait_for_socket};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use serde_json::{Value, json};
use std::io::Write;
use std::os::unix::net::UnixStream;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

fn system(home: &Home) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token("system.token")));
    client
}

fn contract(run_id: &str) -> Value {
    let example =
        include_str!("../../../schemas/examples/run/good/task-contract-question-without-git.json");
    let mut body =
        serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
    body["run_id"] = json!(run_id);
    body["project"]["project_id"] = json!("proj-alpha");
    body["deadline_utc"] = json!(
        (OffsetDateTime::now_utc() + time::Duration::hours(1))
            .format(&Rfc3339)
            .expect("the time formats")
    );
    body
}

/// Gives a run 10,000 open effects through the ledger file, as its own runtime will write them (M1.3). The ledger makes the
/// first one. The others are copies of its row in one commit: each commit waits for the drive, and 10,000 of them would
/// hold it for every other program.
fn ten_thousand_effects(home: &Home, run_id: &str) {
    let path = home.path().join("state").join("ledger.sqlite");
    let ledger =
        Ledger::open(&path, Arc::new(SystemClock), Arc::new(RandomIds)).expect("the ledger opens");
    let lease = harness_ledger::runs::take_lease(&ledger, run_id).expect("the lease is taken");
    let effect = harness_ledger::effects::NewEffect {
        kind: "file_write".to_owned(),
        target: format!("00000-{}", "τ/".repeat(200)),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let first = harness_ledger::effects::prepare(&ledger, run_id, lease.lease_epoch, &effect)
        .expect("the effect is prepared");
    drop(ledger);
    let made = rusqlite::Connection::open(path)
        .expect("the ledger file")
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
             INSERT INTO effects (effect_id, run_id, kind, target, state, updated_at)
             SELECT printf('effect-copy-%05d', i), run_id, kind, printf('%05d', i) || substr(target, 6), state, updated_at
             FROM effects, n WHERE effect_id = ?1",
            [&first.effect_id],
        )
        .expect("the copies");
    assert_eq!(made, 9_999);
}

#[test]
fn a_receipt_of_ten_thousand_effects_is_too_large_to_send_and_is_kept_whole() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let made = owner.call(
        "run.submit",
        json!({"command_id": "cmd-big", "contract": contract("run-big")}),
    );
    assert!(made.get("result").is_some(), "run: {made}");

    ten_thousand_effects(&home, "run-big");

    let refused = owner.call("run.review", json!({"run_id": "run-big"}));
    assert_eq!(refused["error"]["code"], json!(-32004), "answer: {refused}");
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_REPLY_TOO_LARGE"),
        "{refused}"
    );
    let digest = refused["error"]["data"]["details"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    let size = refused["error"]["data"]["details"]["size"]
        .as_u64()
        .expect("a size");
    assert!(
        size > 4 * 1024 * 1024,
        "the receipt is larger than four mebibytes: {size}"
    );
    let kept = std::fs::metadata(home.path().join("store").join("blobs").join(&digest))
        .expect("the receipt is kept as a blob")
        .len();
    assert_eq!(kept, size, "the blob holds the whole receipt");
    assert!(
        !refused.to_string().contains("00042-"),
        "the refusal does not repeat the effects"
    );
}

/// Fills the kernel of this home, and looks that the client after the last one hears why it is refused while the others keep working.
fn the_one_after(places: usize, home: &Home) {
    let mut open: Vec<Client> = Vec::new();
    for _ in 0..places {
        let mut client = Client::connect(&home.socket());
        client.handshake(None);
        open.push(client);
    }
    let mut extra = Client::connect(&home.socket());
    let refused = extra.read_message();
    assert_eq!(
        refused["error"]["data"]["code"],
        json!("ERR_TOO_MANY_CLIENTS"),
        "{refused}"
    );
    assert_eq!(refused["error"]["code"], json!(-32004), "{refused}");
    for client in &mut open {
        let answer = client.call("kernel.ping", json!({}));
        assert_eq!(answer["result"]["pong"], json!(true));
    }
    drop(open.pop());
    std::thread::sleep(Duration::from_millis(300));
    let mut later = Client::connect(&home.socket());
    later.handshake(None);
    assert_eq!(
        later.call("kernel.ping", json!({}))["result"]["pong"],
        json!(true)
    );
}

/// The kernel asks for more open files than a program gets at first, and has 256 places then.
#[test]
fn a_client_after_the_256th_is_refused_with_too_many_clients_and_the_others_keep_working() {
    common::more_files_for_this_test();
    let home = Home::new();
    let _kernel = start(&home);
    the_one_after(256, &home);
}

#[test]
fn with_few_open_files_the_65th_client_is_refused_and_the_others_keep_working() {
    let home = Home::new();
    let _kernel = start_with_few_files(&home, 256);
    the_one_after(64, &home);
}

fn start_with_few_files(home: &Home, files: u32) -> common::Kernel {
    let mut limited = Command::new("/bin/sh");
    limited
        .args(["-c", &format!("ulimit -n {files} && exec \"$0\" \"$@\"")])
        .arg(kernel_binary());
    let kernel = spawn_by(limited, &home.path(), &[], &[]);
    wait_for_socket(&home.socket());
    kernel
}

/// A user may have few open files, and then the kernel cannot ask for more. With three for each client, 64 clients left too few for the
/// commands in the sandbox, and these ended with "too many open files".
#[test]
fn sixty_four_clients_take_no_more_than_two_open_files_each() {
    let home = Home::new();
    let _kernel = start_with_few_files(&home, 176);
    let mut open: Vec<Client> = Vec::new();
    for _ in 0..64 {
        let mut client = Client::connect(&home.socket());
        client.handshake(None);
        open.push(client);
    }
    for client in &mut open {
        let answer = client.call("kernel.ping", json!({}));
        assert_eq!(answer["result"]["pong"], json!(true));
    }
}

/// A hundred and twenty connect at once, which the queue of the system holds (128 on a Mac), and nobody waits longer than the kernel needs to
/// answer. One after the other with a pause of five milliseconds behind each, the last one waited 0.6 seconds at the least. On a busy computer a
/// round can take longer for other reasons, so the best of eight counts.
#[test]
fn many_that_come_at_once_do_not_wait_one_after_the_other() {
    common::more_files_for_this_test();
    let home = Home::new();
    let _kernel = start(&home);
    let mut best = Duration::MAX;
    for _ in 0..8 {
        let began = Instant::now();
        let mut come: Vec<Client> = (0..120).map(|_| Client::connect(&home.socket())).collect();
        for client in &mut come {
            client.handshake(None);
        }
        best = best.min(began.elapsed());
        drop(come);
        // The places are free again when the kernel has seen that these have gone.
        std::thread::sleep(Duration::from_millis(400));
    }
    assert!(
        best < Duration::from_millis(450),
        "120 clients were in after {best:?}"
    );
}

/// Whoever connects without a word takes a place and no time: a hundred of them come first, and the next one is answered.
#[test]
fn a_hundred_that_say_nothing_do_not_hold_up_the_next_one() {
    common::more_files_for_this_test();
    let home = Home::new();
    let _kernel = start(&home);
    let silent: Vec<UnixStream> = (0..100)
        .map(|_| UnixStream::connect(home.socket()).expect("the queue holds them"))
        .collect();
    let began = Instant::now();
    let mut next = Client::connect(&home.socket());
    next.handshake(None);
    assert_eq!(
        next.call("kernel.ping", json!({}))["result"]["pong"],
        json!(true)
    );
    assert!(
        began.elapsed() < Duration::from_secs(5),
        "it waits for none of the silent ones, who have ten seconds for their first word"
    );
    drop(silent);
}

#[test]
fn a_client_that_sends_nothing_or_half_a_line_does_not_block_the_others() {
    let home = Home::new();
    let _kernel = start(&home);
    let silent = UnixStream::connect(home.socket()).expect("connects");
    let mut half = UnixStream::connect(home.socket()).expect("connects");
    half.write_all(b"{\"jsonrpc\": \"2.0\", \"id\":")
        .expect("writes half a line");
    let started = Instant::now();
    let mut normal = Client::connect(&home.socket());
    normal.handshake(None);
    for _ in 0..20 {
        assert_eq!(
            normal.call("kernel.ping", json!({}))["result"]["pong"],
            json!(true)
        );
    }
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "the others answer while two clients are silent"
    );
    drop(silent);
    drop(half);
}

#[test]
fn a_socket_path_longer_than_the_system_allows_is_refused_at_start() {
    let base = Home::new();
    let long = base.path().join("x".repeat(90));
    std::fs::create_dir_all(&long).ok();
    let mut kernel = common::spawn_at(&long, &[]);
    let deadline = Instant::now() + Duration::from_secs(120);
    let status = loop {
        if let Ok(Some(status)) = kernel.child.try_wait() {
            break status;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel exits when the path is too long"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(!status.success(), "a long path is refused: {status:?}");
    let mut stderr = String::new();
    if let Some(mut pipe) = kernel.child.stderr.take() {
        use std::io::Read;
        pipe.read_to_string(&mut stderr).ok();
    }
    assert!(
        stderr.contains("socket path"),
        "the refusal names the cause: {stderr}"
    );
}

/// The receipt of 10,000 effects is kept whole, and it reads back in ranges after a restart, so the caller
/// gets the whole receipt (decision 0002).
#[test]
fn a_receipt_of_ten_thousand_effects_reads_back_in_ranges_after_a_restart() {
    let home = Home::new();
    let mut first = start(&home);
    let mut system = system(&home);
    let created = system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    assert!(created.get("result").is_some(), "session: {created}");
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let made = owner.call(
        "run.submit",
        json!({"command_id": "cmd-read", "contract": contract("run-read")}),
    );
    assert!(made.get("result").is_some(), "run: {made}");
    ten_thousand_effects(&home, "run-read");
    let refused = owner.call("run.review", json!({"run_id": "run-read"}));
    let digest = refused["error"]["data"]["details"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned();
    let size = refused["error"]["data"]["details"]["size"]
        .as_u64()
        .expect("a size");
    first.stop();

    let _restarted = start(&home);
    let mut after = Client::connect(&home.socket());
    after.handshake(Some(&home.token("owner.token")));
    let mut whole: Vec<u8> = Vec::new();
    let step = 1 << 20;
    while (whole.len() as u64) < size {
        let offset = whole.len() as u64;
        let length = step.min(size - offset);
        let range = after.call(
            "store.get_blob",
            json!({"sha256": digest, "project_id": "home", "offset": offset, "length": length}),
        );
        let text = range["result"]["data_hex"]
            .as_str()
            .expect("a range of the receipt");
        whole.extend(
            (0..text.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap_or(0)),
        );
    }
    let receipt: Value = serde_json::from_slice(&whole).expect("the receipt reads back as JSON");
    assert_eq!(
        receipt["result"]["effects"].as_array().map(Vec::len),
        Some(10_000),
        "all effects are back"
    );
}
