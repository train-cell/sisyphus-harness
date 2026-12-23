//! The pointer switch in the real kernel, over the ledger's own journal: a rollback killed at each step of the switch
//! ends in one correct state at the next start, and a switch that a person's edit makes undecidable never stops a
//! later start (plan Appendix A, "Recovery protocol"; decision 0002, "Pointer switch").
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{killed_at, live_folder, promote, stage_versions, system};
use common::{Client, Home, start};
use serde_json::{Value, json};

const ARTIFACT: &str = "switch-roll";

/// A home with two versions, the second one live, and the request that rolls back to the first.
fn rolled(home: &Home) -> (Vec<String>, Value) {
    let mut kernel = start(home);
    let mut client = system(home);
    let digests = stage_versions(
        &mut client,
        home,
        ARTIFACT,
        &[
            ("switch-0", "πρώτη έκδοση".as_bytes()),
            ("switch-1", "δεύτερη έκδοση".as_bytes()),
        ],
    );
    drop(client);
    kernel.stop();
    for digest in &digests {
        promote(home, ARTIFACT, digest);
    }
    let params = json!({"artifact_id": ARTIFACT, "sha256": digests[0], "command_id": "cmd-switch"});
    (digests, params)
}

fn drift(client: &mut Client) -> Value {
    client.call("store.check_drift", json!({"artifact_id": ARTIFACT}))["result"].clone()
}

#[test]
fn a_rollback_killed_at_each_step_of_the_switch_is_decided_by_the_next_start() {
    for point in [
        "store.switch.after_prepare",
        "store.switch.after_replace",
        "store.switch.after_switched",
    ] {
        let home = Home::new();
        let (digests, params) = rolled(&home);
        killed_at(&home, point, "store.rollback", &params);
        // Before the next start the files are in one of the two versions, whole.
        let _restarted = start(&home);
        let mut after = system(&home);
        let state = drift(&mut after);
        assert_eq!(state["drifted"], json!(false), "{point}: {state}");
        let first = after.call("store.rollback", params.clone());
        assert_eq!(
            first["result"]["promoted_sha256"],
            json!(digests[1]),
            "{point}: the repeat answers the first result: {first}"
        );
        let repeat = after.call("store.rollback", params);
        assert_eq!(repeat["result"], first["result"], "{point}");
        let state = drift(&mut after);
        assert_eq!(state["promoted"], json!(digests[0]), "{point}: {state}");
        assert_eq!(state["drifted"], json!(false), "{point}: {state}");
        assert_eq!(
            std::fs::read(live_folder(&home, ARTIFACT).join("a.txt")).expect("the live file"),
            "πρώτη έκδοση".as_bytes(),
            "{point}"
        );
    }
}

#[test]
fn an_edit_during_an_open_switch_is_kept_and_every_later_start_still_works() {
    for point in ["store.switch.after_prepare", "store.switch.after_replace"] {
        let home = Home::new();
        let (_digests, params) = rolled(&home);
        killed_at(&home, point, "store.rollback", &params);
        let edited = live_folder(&home, ARTIFACT).join("a.txt");
        std::fs::write(&edited, "η αλλαγή ενός ανθρώπου").expect("the edit");
        for round in 1..=3 {
            let mut kernel = start(&home);
            let mut client = system(&home);
            let answer = client.call("kernel.ping", json!({}));
            assert!(answer.get("result").is_some(), "{point} start {round}");
            assert_eq!(
                std::fs::read_to_string(&edited).expect("the edit is kept"),
                "η αλλαγή ενός ανθρώπου",
                "{point} start {round}"
            );
            drop(client);
            kernel.stop();
        }
    }
}

/// The store decides its recovery by its own table, and the ledger refuses what its table does not allow. A move that
/// only one of them allows would stop a start.
#[test]
fn the_journal_of_the_ledger_allows_exactly_the_moves_of_the_store() {
    use harness_ledger::journal::{JournalState, allowed};
    use harness_protocol::contracts_generated::artifact_generated::PromotionState;
    let states = [
        (JournalState::Prepared, PromotionState::Prepared),
        (JournalState::Switched, PromotionState::Switched),
        (JournalState::Finalized, PromotionState::Finalized),
        (JournalState::Reverted, PromotionState::Reverted),
        (JournalState::NeedsReview, PromotionState::NeedsReview),
    ];
    for (from, store_from) in states {
        for (to, store_to) in states {
            assert_eq!(
                allowed(from, to),
                harness_store::ports::transition(store_from, store_to).is_ok(),
                "{from:?} to {to:?}"
            );
        }
    }
}
