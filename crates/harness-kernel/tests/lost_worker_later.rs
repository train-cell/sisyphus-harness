//! What the kernel does about the lost worker of an ended run when it cannot write in that moment.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{RUN, World};
use harness_kernel::workers::{GRACE, abandon_ended};
use harness_ledger::effects::{self, NewEffect};
use harness_protocol::contracts_generated::run_generated::EffectState;
use std::time::{Duration, Instant};

/// Another program holds the ledger, for example one that copies it. The kernel said "until the next start" and never tried again.
#[test]
fn a_busy_ledger_does_not_leave_the_effects_of_a_lost_worker_open() {
    let world = World::new();
    let app = &world.app;
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "α.txt".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    };
    let sent = effects::prepare(&app.ledger, RUN, 0, &effect).unwrap();
    effects::dispatch(&app.ledger, &sent.effect_id, 0).unwrap();
    let state = || effects::get(&app.ledger, &sent.effect_id).unwrap().state;
    let worker = world.worker();
    world.cancel();
    drop(worker);
    std::thread::sleep(GRACE + Duration::from_millis(500));

    let busy = rusqlite::Connection::open(app.home.ledger_path()).unwrap();
    busy.execute_batch("BEGIN IMMEDIATE").unwrap();
    abandon_ended(app);
    assert_eq!(state(), EffectState::Dispatched, "nobody could write");
    // The loop of the server calls this every few milliseconds, and each attempt waits for the ledger. So it leaves some time between them.
    let begun = Instant::now();
    abandon_ended(app);
    assert!(begun.elapsed() < Duration::from_millis(500));
    busy.execute_batch("ROLLBACK").unwrap();

    let end = Instant::now() + GRACE * 3;
    while state() != EffectState::Unknown {
        assert!(Instant::now() < end, "it never tried again");
        abandon_ended(app);
        std::thread::sleep(Duration::from_millis(20));
    }
    let said = std::fs::read_dir(app.home.logs_dir())
        .unwrap()
        .map(|file| std::fs::read_to_string(file.unwrap().path()).unwrap())
        .collect::<String>();
    assert_eq!(said.matches("ERR_LOCKED").count(), 1, "{said}");
}
