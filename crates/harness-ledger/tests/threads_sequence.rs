//! Property check: whatever the number of writer threads and appends, a run's sequence has no gap and no repeat.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{contract, fresh, seed_session_on};
use harness_ledger::runs::{self, CommandKey, EventDraft, RunEventRequest, SubmitRun};
use harness_protocol::contracts_generated::run_generated::RunEventType;
use proptest::prelude::*;
use serde_json::json;
use std::sync::Arc;

fn append(
    ledger: &harness_ledger::Ledger,
) -> harness_ledger::Result<runs::Answer<runs::EventReceipt>> {
    runs::append_event(
        ledger,
        &RunEventRequest {
            key: None,
            run_id: "run-one".into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({ "note": "Καλημέρα" }),
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        },
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]

    #[test]
    fn the_run_sequence_is_gap_free_for_any_number_of_threads(threads in 1usize..=6, per_thread in 1usize..=20) {
        let (_home, ledger) = fresh();
        seed_session_on(&ledger, "session-one");
        runs::submit(
            &ledger,
            SubmitRun {
                key: CommandKey { principal: "owner".into(), command_id: "cmd-1".into() },
                contract: contract("run-one", "session-one", "Γράψε", &[("tests", true)]),
                parent_run_id: None,
            },
        )
        .unwrap();
        let ledger = Arc::new(ledger);
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let ledger = Arc::clone(&ledger);
                std::thread::spawn(move || {
                    for _ in 0..per_thread {
                        append(&ledger).unwrap();
                    }
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        let total = (threads * per_thread) as i64;
        prop_assert_eq!(runs::get(&ledger, "run-one").unwrap().last_seq, total);
        let sequence: Vec<i64> = runs::events_after(&ledger, "run-one", 0, 1000)
            .unwrap()
            .iter()
            .map(|event| event.run_seq)
            .collect();
        prop_assert_eq!(sequence, (1..=total).collect::<Vec<i64>>());
    }
}
