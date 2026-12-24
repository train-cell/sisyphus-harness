//! Cleanup of stored content: the kernel reclaims at start and once a day. A blob that a reference
//! holds is kept; a blob with no reference past the grace is removed. A kill during the cleanup loses no
//! referenced blob, and the next start finishes the cleanup.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use std::fs::{self, File};
use std::os::unix::process::ExitStatusExt;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use common::in_process::World;
use common::{Client, Home, fault_proof, spawn_with_env, start, wait_for_socket};
use harness_kernel::app::App;
use harness_kernel::maintenance::Rhythm;
use harness_kernel::server::serve_with;
use harness_ledger::Ledger;
use harness_ledger::blobs as ledger_blobs;
use harness_ledger::clock::{Clock, FixedClock, SystemClock};
use harness_ledger::ids::RandomIds;
use serde_json::json;
use std::process::ExitStatus;
use std::time::Instant;

use common::Kernel;

fn system(home: &Home) -> Client {
    let mut system = Client::connect(&home.socket());
    system.handshake(Some(&home.token("system.token")));
    system
}

fn owner(home: &Home) -> Client {
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    owner
}

fn put(client: &mut Client, text: &str) -> String {
    let hex: String = text.bytes().map(|byte| format!("{byte:02x}")).collect();
    let answer = client.call(
        "store.put_blob",
        json!({"project_id": "proj-alpha", "retention_class": "session", "data_hex": hex}),
    );
    answer["result"]["sha256"]
        .as_str()
        .expect("a digest")
        .to_owned()
}

/// Waits for the kernel to die at its fault point.
fn wait_death(kernel: &mut Kernel) -> ExitStatus {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Ok(Some(status)) = kernel.child.try_wait() {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "the kernel did not reach its fault point"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn ledger_of(home: &Home) -> Ledger {
    Ledger::open(
        &home.path().join("state").join("ledger.sqlite"),
        Arc::new(SystemClock),
        Arc::new(RandomIds),
    )
    .expect("the ledger opens beside the kernel")
}

/// Ages every blob row past the grace, and makes every blob file old, so that both passes of the cleanup see it.
fn age_everything(home: &Home) {
    let connection =
        rusqlite::Connection::open(home.path().join("state").join("ledger.sqlite")).unwrap();
    connection
        .execute(
            "UPDATE blobs SET created_at = '2020-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE blob_access SET stored_at = '2020-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
    let old = SystemTime::now() - Duration::from_secs(60 * 60 * 24 * 365);
    for entry in fs::read_dir(home.path().join("store").join("blobs")).unwrap() {
        let file = File::options()
            .write(true)
            .open(entry.unwrap().path())
            .unwrap();
        file.set_modified(old).unwrap();
    }
}

fn readable(client: &mut Client, digest: &str) -> bool {
    client
        .call(
            "store.get_blob",
            json!({"sha256": digest, "project_id": "proj-alpha", "offset": 0, "length": 1}),
        )
        .get("result")
        .is_some()
}

#[test]
fn a_referenced_blob_is_kept_and_an_unreferenced_one_is_removed_at_the_next_start() {
    let home = Home::new();
    let mut first = start(&home);
    let mut client = system(&home);
    let kept = put(&mut client, "κρατημένο περιεχόμενο");
    let removed = put(&mut client, "άχρηστο περιεχόμενο");
    first.stop();
    let ledger = ledger_of(&home);
    ledger_blobs::add_ref(&ledger, &kept, "run", "run-keep").expect("the reference is added");
    drop(ledger);
    age_everything(&home);
    let _second = start(&home);
    let mut after = owner(&home);
    assert!(readable(&mut after, &kept), "the referenced blob is kept");
    let gone = after.call(
        "store.get_blob",
        json!({"sha256": removed, "project_id": "proj-alpha", "offset": 0, "length": 1}),
    );
    assert_eq!(
        gone["error"]["data"]["code"],
        json!("ERR_NOT_FOUND"),
        "{gone}"
    );
}

#[test]
fn the_words_of_an_old_message_are_gone_after_the_next_start_and_one_that_waits_is_there() {
    let home = Home::new();
    let ledger_file = home.path().join("state").join("ledger.sqlite");
    let mut first = start(&home);
    let mut client = system(&home);
    let send = |client: &mut Client, key: &str, words: &str| {
        let message = json!({"target": "echo", "key": key, "payload": {"text": words},
            "next_retry_utc": "2020-01-01T00:00:00Z"});
        let answer = client.call("ledger.outbox_enqueue", message);
        answer["result"]["outbox"]["outbox_id"]
            .as_str()
            .expect("an ID")
            .to_owned()
    };
    let done = send(&mut client, "done", "Τα λόγια που παραδόθηκαν");
    send(&mut client, "waits", "Τα λόγια που περιμένουν");
    first.stop();
    // Delivered 31 days ago, by the ledger itself with a clock that stands there.
    let month_ago = SystemClock.now_ms() - 31 * 24 * 60 * 60 * 1000;
    let then = Ledger::open(
        &ledger_file,
        Arc::new(FixedClock::new(month_ago)),
        Arc::new(RandomIds),
    )
    .unwrap();
    harness_ledger::outbox::ack(&then, &done).unwrap();
    drop(then);
    let _second = start(&home);
    let connection = rusqlite::Connection::open(ledger_file).unwrap();
    let left: String = connection
        .query_row(
            "SELECT group_concat(payload_json) FROM durable_outbox",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, "{\"text\":\"Τα λόγια που περιμένουν\"}");
}

#[test]
fn a_kill_during_the_cleanup_at_start_loses_no_referenced_blob_and_the_next_start_finishes() {
    let home = Home::new();
    let mut first = start(&home);
    let mut client = system(&home);
    let kept = put(&mut client, "κρατημένο περιεχόμενο");
    let removed = put(&mut client, "άχρηστο περιεχόμενο");
    first.stop();
    let ledger = ledger_of(&home);
    ledger_blobs::add_ref(&ledger, &kept, "run", "run-keep").expect("the reference is added");
    drop(ledger);
    age_everything(&home);
    let marker = home.path().join("fault-marker.jsonl");
    let mut doomed = spawn_with_env(
        &home,
        &[
            ("HARNESS_FAULT", "store.blob.after_take:1"),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
        ],
    );
    let status = wait_death(&mut doomed);
    assert_eq!(status.signal(), Some(9), "killed by SIGKILL: {status:?}");
    let proof = fault_proof(&marker).expect("the proof line is written before the kill");
    assert_eq!(proof["fault"], json!("store.blob.after_take"));
    assert_eq!(proof["count"], json!(1));
    assert_eq!(proof["pid"], json!(doomed.child.id()), "this process");
    let _restarted = start(&home);
    let mut after = owner(&home);
    assert!(
        readable(&mut after, &kept),
        "the referenced blob survives the kill"
    );
    let gone = after.call(
        "store.get_blob",
        json!({"sha256": removed, "project_id": "proj-alpha", "offset": 0, "length": 1}),
    );
    assert_eq!(
        gone["error"]["data"]["code"],
        json!("ERR_NOT_FOUND"),
        "the next start finishes it: {gone}"
    );
}

/// Content that is stored again starts a new grace period (decision 0002, "Cleanup of blobs"), for the project that
/// stored it first and for another one. The rows are aged while the kernel runs, so that the second store is the only
/// new thing about the content.
#[test]
fn content_that_is_stored_again_after_the_grace_is_kept_by_the_next_cleanup() {
    for project in ["proj-alpha", "proj-beta"] {
        let home = Home::new();
        let mut first = start(&home);
        let mut client = system(&home);
        let digest = put(&mut client, "ξανά το ίδιο περιεχόμενο");
        age_everything(&home);
        let hex: String = "ξανά το ίδιο περιεχόμενο"
            .bytes()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let again = client.call(
            "store.put_blob",
            json!({"project_id": project, "retention_class": "session", "data_hex": hex}),
        );
        assert_eq!(again["result"]["sha256"], json!(digest), "{again}");
        first.stop();
        let _second = start(&home);
        let mut after = owner(&home);
        let read = after.call(
            "store.get_blob",
            json!({"sha256": digest, "project_id": project, "offset": 0, "length": 1}),
        );
        assert!(
            read.get("result").is_some(),
            "{project} stored it a moment ago: {read}"
        );
    }
}

/// The loop of the kernel in this process, with a rhythm that no test could wait for in the program itself. It ends with the test.
struct Serving {
    app: Arc<App>,
    thread: Option<std::thread::JoinHandle<std::io::Result<()>>>,
}

impl Serving {
    fn begin(world: &World, rhythm: Rhythm) -> Self {
        let app = Arc::clone(&world.app);
        let own = Arc::clone(&app);
        let thread = Some(std::thread::spawn(move || serve_with(&own, None, rhythm)));
        wait_for_socket(&world.home.socket());
        Self { app, thread }
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.app.request_stop();
        if let Some(Err(_)) = self.thread.take().map(std::thread::JoinHandle::join) {
            eprintln!("the loop of the kernel has failed");
        }
    }
}

/// A gateway is connected for weeks and asks all the time. What its people wrote must not stay for ever because of that.
#[test]
fn a_client_that_is_always_connected_and_asks_all_the_time_holds_up_no_daily_cleanup_and_a_run_at_work_does()
 {
    let world = World::new();
    // The worker of a run. Its connection is its sign of life.
    let worker = world.worker();
    let every = Duration::from_millis(20);
    let rhythm = Rhythm {
        every,
        quiet: Duration::from_secs(3600),
    };
    let _serving = Serving::begin(&world, rhythm);
    let mut gateway = system(&world.home);
    let message = json!({"target": "gateway/mock", "key": "old", "payload": {"text": "Τα λόγια από παλιά"},
        "next_retry_utc": "2020-01-01T00:00:00Z"});
    let made = gateway.call("ledger.outbox_enqueue", message);
    let id = &made["result"]["outbox"]["outbox_id"];
    let done = gateway.call("ledger.outbox_ack", json!({"outbox_id": id}));
    assert_eq!(done["result"]["state"], json!("acked"), "{done}");
    let beside =
        rusqlite::Connection::open(world.home.path().join("state").join("ledger.sqlite")).unwrap();
    beside
        .execute(
            "UPDATE durable_outbox SET next_retry_utc = '2020-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
    let mut is_there = || {
        let page = json!({"target": "gateway/mock", "limit": 1});
        assert!(gateway.call("ledger.outbox_pending", page)["result"].is_array());
        beside
            .query_row("SELECT count(*) FROM durable_outbox", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap()
            == 1
    };
    // The kernel looks ten times a second. Nothing can be seen of a look that does nothing, so this waits for many of them.
    let begun = Instant::now();
    while begun.elapsed() < every * 75 {
        assert!(is_there(), "a run is at work");
    }
    drop(worker);
    let deadline = Instant::now() + Duration::from_secs(60);
    while is_there() {
        assert!(Instant::now() < deadline, "the old message is still there");
    }
}
