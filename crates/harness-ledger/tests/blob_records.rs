//! A record that names stored content keeps it: the messages of a turn snapshot, of its copy in a fork, the evidence
//! of a run and of an arena attempt. Without the reference the cleanup would delete it 14 days after it was stored
//! (plan Appendix A, "Storage limits": track references, reclaim what nothing refers to).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, finish_with, submit_goal, to_verifying};
use common::{fresh_clocked, hash_of, receipt, seed_session_on};
use harness_ledger::arena::{self, NewArenaRun, NewExperiment, NewResult, Usage};
use harness_ledger::blobs::{self, GRACE_SECONDS};
use harness_ledger::runs::{self, EventDraft, RunEventRequest};
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::{FixedClock, Ledger, sessions};
use harness_protocol::contracts_generated::run_generated::RunEventType;
use serde_json::json;

fn store(ledger: &Ledger, text: &str) -> String {
    let digest = hash_of(text);
    blobs::put(ledger, &digest, "project-one", 20, "evidence").unwrap();
    digest
}

/// What a cleanup takes a day after the grace period of everything stored so far.
fn taken_after_the_grace(ledger: &Ledger, clock: &FixedClock) -> Vec<String> {
    clock.advance((GRACE_SECONDS + 24 * 60 * 60) * 1000);
    blobs::reclaim(ledger, &blobs::grace_cutoff(ledger)).unwrap()
}

#[test]
fn a_snapshot_and_its_copy_in_a_fork_keep_the_messages_that_they_name() {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    let message = store(&ledger, "το μήνυμα του γύρου");
    let output = store(&ledger, "the output of a tool");
    let unused = store(&ledger, "nothing names this");
    let missing = hash_of("this content was never stored");
    let (first, _) = snapshots::save(
        &ledger,
        &NewSnapshot {
            session_id: SESSION.into(),
            turn_index: 1,
            parent_snapshot_id: None,
            project_id: Some("project-one".into()),
            git_branch: None,
            git_head_sha: None,
            model_id: "model-one".into(),
            tokenizer_profile_id: "tok-one".into(),
            context_budget: json!({ "system": 120 }),
            messages_manifest: json!([
                { "position": 0, "role": "user", "content_sha256": message },
                { "position": 1, "role": "tool", "content_sha256": missing, "handle": format!("evidence://{output}") },
            ]),
            hooks_executed: json!([]),
            compaction_diff: None,
            pinned_state: json!({}),
        },
    )
    .unwrap();
    sessions::fork(&ledger, SESSION, 1, Some("sess-fork".into())).unwrap();
    assert_eq!(taken_after_the_grace(&ledger, &clock), [unused]);
    let owners: Vec<(String, String)> = rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .prepare("SELECT owner_kind, owner_id FROM blob_refs WHERE sha256 = ?1 ORDER BY owner_kind")
        .unwrap()
        .query_map([&message], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let copy = snapshots::get(&ledger, "sess-fork", 1).unwrap();
    assert_eq!(
        owners,
        [
            ("fork".to_owned(), copy.snapshot_id),
            ("snapshot".to_owned(), first.snapshot_id)
        ]
    );
}

#[test]
fn a_run_keeps_the_evidence_of_its_events_and_of_its_receipt() {
    let (_home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    submit_goal(&ledger, "cmd-1", "Γράψε το αρχείο").unwrap();
    let log = store(&ledger, "the log of the test run");
    let diff = store(&ledger, "η διαφορά του αρχείου");
    to_verifying(&ledger);
    runs::append_event(
        &ledger,
        &RunEventRequest {
            key: None,
            run_id: RUN.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type: RunEventType::Status,
                payload: json!({ "text": "the tests ran" }),
                handle: Some(format!("evidence://{log}")),
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: Vec::new(),
        },
    )
    .unwrap();
    let mut finished = receipt(
        RUN,
        "failed",
        Some("tests_failed"),
        &[("check-1", "failed")],
    );
    finished["evidence"] = json!([format!("evidence://{diff}")]);
    finish_with(&ledger, "finish-1", finished).unwrap();
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
}

#[test]
fn an_arena_attempt_keeps_its_evidence() {
    let (_home, ledger, clock) = fresh_clocked();
    let evidence = store(&ledger, "the transcript of the attempt");
    arena::register(
        &ledger,
        &NewExperiment {
            experiment_id: "exp-1".into(),
            hypothesis: "ο βοηθός απαντά σωστά".into(),
            primary_outcome: "pass".into(),
            margin: 0.05,
            max_attempts: 3,
            stopping_rule: "fixed".into(),
            scorer_sha256: hash_of("scorer"),
            registered_utc: "2026-12-23T10:00:00.000Z".into(),
            verdict: None,
        },
    )
    .unwrap();
    arena::start_run(
        &ledger,
        &NewArenaRun {
            arena_run_id: "arun-1".into(),
            experiment_id: Some("exp-1".into()),
            purpose: "candidate".into(),
            arm: "candidate".into(),
            model_id: "model-a".into(),
            suite_id: "suite-1".into(),
            suite_sha256: hash_of("suite"),
            settings: json!({ "temperature": 0 }),
            cache_state: "unknown".into(),
            started_utc: "2026-12-23T10:01:00.000Z".into(),
            finished_utc: None,
            attempts: Vec::new(),
            report: None,
        },
    )
    .unwrap();
    arena::record_result(
        &ledger,
        "arun-1",
        &NewResult {
            task_id: "task-1".into(),
            repetition: 1,
            outcome: "solved".into(),
            turns: None,
            tool_errors: None,
            wall_ms: None,
            evidence_sha256: evidence,
            usage: Usage {
                input_uncached_tokens: None,
                input_cached_tokens: None,
                output_tokens: None,
                reasoning_tokens: None,
                cost_usd: None,
                cost_source: None,
            },
        },
    )
    .unwrap();
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
}
