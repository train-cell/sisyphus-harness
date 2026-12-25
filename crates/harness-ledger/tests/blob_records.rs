//! A record that names stored content keeps it: the messages of a turn snapshot, of its copy in a fork, the evidence
//! of a run and of an arena attempt. Without the reference the cleanup would delete it 14 days after it was stored
//! (plan Appendix A, "Storage limits": track references, reclaim what nothing refers to).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, finish_with, submit_goal, to_verifying};
use common::{Home, fresh_clocked, hash_of, receipt, seed_session_on};
use harness_ledger::approvals::{self, ApprovalKind, NewApproval};
use harness_ledger::arena::{self, EndOfRun, NewArenaRun, NewExperiment, NewResult, Usage};
use harness_ledger::blobs::{self, GRACE_SECONDS};
use harness_ledger::cron::{self, Ending, MissedRunPolicy, Moment, NewJob, OriginKind};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::evolution::candidates::{
    self, CandidateStatus, Evidence, Mode, NewCandidate, TrustRing,
};
use harness_ledger::evolution::contracts::{self, ChangeContract};
use harness_ledger::handoffs::{self, NewHandoff};
use harness_ledger::memory::{self, NoteDraft};
use harness_ledger::runs::{self, EventDraft, RunEventRequest};
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::{FixedClock, Ledger, outbox, retention, sessions};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use harness_protocol::contracts_generated::run_generated::RunEventType;
use serde_json::{Map, json};

fn store(ledger: &Ledger, text: &str) -> String {
    let digest = hash_of(text);
    blobs::put(ledger, &digest, "project-one", 20, "session").unwrap();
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
fn an_arena_attempt_its_run_and_its_experiment_keep_what_they_name() {
    let (_home, ledger, clock) = fresh_clocked();
    let evidence = store(&ledger, "the transcript of the attempt");
    let scorer = store(&ledger, "the scorer");
    let suite = store(&ledger, "the suite");
    let settings = store(&ledger, "the settings file");
    let report = store(&ledger, "the full report");
    let journal = store(&ledger, "the journal");
    arena::register(
        &ledger,
        &NewExperiment {
            experiment_id: "exp-1".into(),
            candidate_id: None,
            hypothesis: "ο βοηθός απαντά σωστά".into(),
            primary_outcome: "pass".into(),
            margin: 0.05,
            max_attempts: 3,
            stopping_rule: "fixed".into(),
            scorer_sha256: scorer,
            registered_utc: "2026-12-23T10:00:00.000Z".into(),
            verdict: None,
        },
    )
    .unwrap();
    arena::record_run(
        &ledger,
        &NewArenaRun {
            arena_run_id: "arun-1".into(),
            experiment_id: Some("exp-1".into()),
            purpose: "candidate".into(),
            arm: "candidate".into(),
            model_id: "model-a".into(),
            suite_id: "suite-1".into(),
            suite_sha256: suite,
            settings: json!({ "temperature": 0, "profile": format!("evidence://{settings}") }),
            cache_state: "unknown".into(),
            started_utc: ledger.now(),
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
            attempt: 1,
            isolation: None,
            outcome: "solved".into(),
            turns: None,
            tool_errors: None,
            wall_ms: None,
            evidence_sha256: evidence,
            usage: Usage {
                input_uncached_tokens: None,
                input_cached_tokens: None,
                cache_write_tokens: None,
                output_tokens: None,
                reasoning_tokens: None,
                cost_usd: None,
                cost_source: None,
            },
        },
    )
    .unwrap();
    let report = json!({ "full": format!("evidence://{report}") });
    let end = EndOfRun {
        arena_run_id: "arun-1".into(),
        finished_utc: ledger.now(),
        journal_sha256: journal,
        report: Some(report),
    };
    arena::finish_run(&ledger, &end).unwrap();
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
}

/// Every other record that names stored content keeps it too: by a digest, or by a handle anywhere in its JSON or text.
#[test]
fn every_record_that_names_content_keeps_it() {
    let (_home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    let mut named = Vec::new();
    let mut handle = |text: &str| {
        let digest = store(&ledger, text);
        named.push(digest.clone());
        format!("evidence://{digest}")
    };
    let goal = format!("Διάβασε το {} πρώτα.", handle("what the contract names"));
    submit_goal(&ledger, "cmd-1", &goal).unwrap();
    let effect = NewEffect {
        kind: "file_write".into(),
        target: "src/lib.rs".into(),
        before_sha256: Some(handle("the file before")["evidence://".len()..].into()),
        after_sha256: Some(handle("the file after")["evidence://".len()..].into()),
        approval_id: None,
    };
    effects::prepare(&ledger, RUN, 0, &effect).unwrap();
    snapshots::save(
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
            context_budget: json!({}),
            messages_manifest: json!([{ "position": 0, "parts": [{ "sha256": handle("a part")["evidence://".len()..] }] }]),
            hooks_executed: json!([]),
            compaction_diff: Some(json!({ "summarized": [handle("what was summarized")] })),
            pinned_state: json!({ "errors": [format!("δες {}.", handle("the pinned error"))] }),
        },
    )
    .unwrap();
    handoffs::write(
        &ledger,
        &NewHandoff {
            project_id: "project-one".into(),
            repo_root: "/Users/example/project".into(),
            git_branch: None,
            session_id: SESSION.into(),
            compaction_epoch: 1,
            active_contract: None,
            open_acs: Some(json!([{ "evidence": handle("an open check") }])),
            pinned_state: json!({ "log": handle("the pinned log") }),
            summary_md: format!("- Το αποτέλεσμα: [log]({})\n", handle("the summary's log")),
        },
    )
    .unwrap();
    approvals::request(
        &ledger,
        &NewApproval {
            session_id: SESSION.into(),
            kind: ApprovalKind::WorktreeMerge,
            summary: "Εφάρμοσε την αλλαγή".into(),
            payload: json!({ "diff": handle("the diff to approve") }),
            principal: "owner".into(),
            run_id: Some(RUN.into()),
            effect_kind: Some("file_write".into()),
            target: "src/lib.rs".into(),
            scopes: vec!["write".into()],
            policy_version: "policy-1".into(),
            nonce: "nonce-one".into(),
            receipt_mac: "mac-placeholder".into(),
            expires_at_utc: "2099-01-01T00:00:00Z".into(),
            base_revision: None,
        },
    )
    .unwrap();
    let due = "2026-12-23T18:00:00.000Z";
    let message = json!({ "attachment": handle("what is delivered") });
    outbox::enqueue(&ledger, "vault", "key-1", &message, due).unwrap();
    let blueprint = handle("the blueprint of the job")["evidence://".len()..].to_owned();
    let planned = cron::register(&ledger, &job(&blueprint)).unwrap();
    let moment = Moment {
        job_id: planned.job_id.clone(),
        scheduled_utc: due.into(),
        at_utc: due.into(),
        next_run_utc: None,
        answers_utc: None,
        summary: Map::new(),
    };
    let begun = cron::begin(&ledger, &moment).unwrap();
    let mut said = Map::new();
    said.insert("full".into(), json!(handle("what the job said in full")));
    let ending = Ending {
        job_id: planned.job_id,
        scheduled_utc: begun.scheduled_utc,
        lease_epoch: 0,
        status: CronStatus::Succeeded,
        at_utc: due.into(),
        tokens_used: None,
        delivery_status: None,
        summary: said,
    };
    cron::end(&ledger, &ending).unwrap();
    let mut candidate = candidate();
    candidate.summary = json!({ "why": handle("why it is proposed") });
    candidates::propose(&ledger, &candidate).unwrap();
    let evidence = Evidence {
        eval_receipt_sha256: Some(handle("the eval receipt")["evidence://".len()..].into()),
        ..Evidence::default()
    };
    candidates::move_to(&ledger, "cand-1", CandidateStatus::Evaluating, &evidence).unwrap();
    let contract = ChangeContract {
        candidate_id: "cand-1".into(),
        mode: Mode::RepairOptimize,
        weakness: "η αναζήτηση χάνει τόνους".into(),
        change: "τόνοι μετά από όλους τους κανόνες".into(),
        expected_fixes: vec![json!({ "task_id": "accents", "outcome": "found" })],
        expected_risks: vec![],
        expected_cost_delta: None,
        expected_time_delta: None,
        undo: vec![json!({ "step": 1, "action": handle("how to undo it") })],
        result: None,
    };
    contracts::write(&ledger, &contract).unwrap();
    let measured = json!({
        "expected_cost_delta": null, "actual_cost_delta": null, "expected_time_delta": null, "actual_time_delta": null,
        "fixes_confirmed": 1, "regressions_seen": 0, "notes": handle("what was measured"),
    });
    contracts::record_result(&ledger, "cand-1", &measured).unwrap();
    assert!(named.len() >= 16);
    let unused = store(&ledger, "nothing names this");
    assert_eq!(taken_after_the_grace(&ledger, &clock), [unused]);
}

#[test]
fn a_message_that_is_forgotten_lets_its_content_go() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = store(&ledger, "το συνημμένο ενός μηνύματος");
    let message = json!({ "attachment": format!("evidence://{digest}") });
    let (row, _) = outbox::enqueue(&ledger, "echo", "key-1", &message, &ledger.now()).unwrap();
    outbox::ack(&ledger, &row.outbox_id).unwrap();
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
    clock.advance(1);
    assert_eq!(retention::prune_outbox(&ledger).unwrap(), 1);
    assert_eq!(taken_after_the_grace(&ledger, &clock), [digest]);
}

#[test]
fn an_entry_and_its_copy_in_a_fork_keep_the_body() {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, SESSION);
    let body = "Ο Σίσυφος ανεβαίνει το βουνό";
    let digest = store(&ledger, body);
    let entry = NewEntry {
        entry_id: Some("entry-1".into()),
        session_id: SESSION.into(),
        parent_entry_id: None,
        turn_index: 0,
        role: "user".into(),
        body: body.into(),
        project_id: Some("project-one".into()),
    };
    entries::append(&ledger, &entry).unwrap();
    sessions::fork(&ledger, SESSION, 0, Some("sess-fork".into())).unwrap();
    assert_eq!(kinds_of(&home, &digest), ["fork", "snapshot"]);
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
}

fn kinds_of(home: &Home, digest: &str) -> Vec<String> {
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut rows = raw
        .prepare("SELECT owner_kind FROM blob_refs WHERE sha256 = ?1 ORDER BY owner_kind")
        .unwrap();
    let kinds = rows.query_map([digest], |row| row.get(0)).unwrap();
    kinds.collect::<Result<_, _>>().unwrap()
}

#[test]
fn a_note_keeps_the_evidence_that_it_names_now() {
    let (_home, ledger, clock) = fresh_clocked();
    let first = store(&ledger, "the first evidence");
    let second = store(&ledger, "το νέο τεκμήριο");
    let mut draft = note(&first);
    memory::upsert(&ledger, &draft).unwrap();
    draft.evidence = vec![json!(format!("evidence://{second}"))];
    memory::upsert(&ledger, &draft).unwrap();
    assert_eq!(taken_after_the_grace(&ledger, &clock), [first]);
}

/// Evidence stays until a person removes it: the plan leaves its retention to the user.
#[test]
fn the_cleanup_never_takes_content_that_was_stored_as_evidence() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("evidence that no record names");
    blobs::put(&ledger, &digest, "project-one", 20, "evidence").unwrap();
    assert!(taken_after_the_grace(&ledger, &clock).is_empty());
    assert!(blobs::has_access(&ledger, &digest, "project-one").unwrap());
}

fn job(blueprint: &str) -> NewJob {
    NewJob {
        job_id: Some("job-1".into()),
        name: "πρωινό".into(),
        trigger: json!({"kind": "once", "at_utc": "2026-12-24T06:00:00Z"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: blueprint.into(),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: Some("2026-12-23T18:00:00.000Z".into()),
    }
}

fn candidate() -> NewCandidate {
    NewCandidate {
        candidate_id: Some("cand-1".into()),
        mode: Mode::RepairOptimize,
        cluster_id: "cluster-1".into(),
        artifact_id: "skill-greek-search".into(),
        organ_kind: None,
        artifact_type: "skill".into(),
        trust_ring: TrustRing::Ring1,
        baseline_sha256: None,
        candidate_sha256: hash_of("v2"),
        summary: json!({}),
    }
}

fn note(evidence: &str) -> NoteDraft {
    NoteDraft {
        evidence: vec![json!(format!("evidence://{evidence}"))],
        ..common::notes::note("20_semantic/σημείωση.md", "Σημείωση", "Η αναζήτηση")
    }
}
