//! Trials: one row for each experiment, written in the transaction that asks the limits.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, submit_goal};
use common::{START_MS, fresh_clocked, seed_session_on};
use harness_ledger::trials::{self, History, NewTrial};
use harness_ledger::{Ledger, LedgerError};

fn trial(cluster: &str, artifact: &str) -> NewTrial {
    NewTrial {
        cluster_id: cluster.into(),
        artifact_id: artifact.into(),
        part: "evolution".into(),
        run_id: RUN.into(),
    }
}

fn begin(ledger: &Ledger, new: &NewTrial, day_start_ms: i64) -> (String, History) {
    let mut seen = None;
    let record = ledger
        .write(|tx| {
            trials::begin_in(ledger, tx, new, day_start_ms, |history| {
                seen = Some(history.clone());
                Ok(())
            })
        })
        .unwrap();
    (record.trial_id, seen.unwrap())
}

#[test]
fn the_history_counts_the_case_the_artifact_and_the_day() {
    let (_home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    let none = History::default();
    let (first, seen) = begin(&ledger, &trial("c1", "Skill"), START_MS);
    assert_eq!(seen, none);
    clock.advance(1000);
    // On the usual disk `skill` is the same folder as `Skill`.
    let (second, seen) = begin(&ledger, &trial("c2", "skill"), START_MS);
    assert_eq!(
        seen,
        History {
            of_cluster: 0,
            last_of_artifact_ms: Some(START_MS),
            since_day_start: 1
        }
    );
    assert_ne!(first, second);
    let (_, seen) = begin(&ledger, &trial("c1", "other"), START_MS + 1);
    assert_eq!(
        seen,
        History {
            of_cluster: 1,
            last_of_artifact_ms: None,
            since_day_start: 1
        }
    );
}

#[test]
fn a_refused_trial_leaves_no_row() {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "goal").unwrap();
    let refused = ledger.write(|tx| {
        trials::begin_in(&ledger, tx, &trial("c1", "a"), 0, |_| {
            Err(LedgerError::Refused {
                code: "ERR_TRIAL_LIMIT",
                rpc: -32004,
                message: "enough".into(),
            })
        })
    });
    assert_eq!(refused.unwrap_err().code(), "ERR_TRIAL_LIMIT");
    assert_eq!(common::runs::count(&home, "trials"), 0);
}
