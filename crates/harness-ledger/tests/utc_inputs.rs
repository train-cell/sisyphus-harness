//! A time that a caller gives may have any form that the contract type `UtcTime` allows. It is stored in the one form
//! of the ledger, because the ledger compares times as text. Anything else is refused with its member.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use harness_ledger::approvals::{self, ApprovalKind, NewApproval};
use harness_ledger::arena::{self, NewArenaRun, NewExperiment};
use harness_ledger::cron::{self, MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::evolution::organs::{self, OrganReport};
use harness_ledger::runs::{self, CommandKey, SubmitRun};
use harness_ledger::{LedgerError, outbox, telemetry};
use harness_protocol::contracts_generated::artifact_generated;
use harness_protocol::contracts_generated::organ_generated::{OrganKind, OrganState};
use harness_protocol::contracts_generated::rpc_generated::UtcTime;
use serde_json::json;

const SHORT: &str = "2026-12-23T17:00:00Z";
const LONG: &str = "2026-12-23T17:00:00.123456789Z";
/// After the time that the ledger of a test shows.
const LATER: &str = "2026-12-23T18:30:00.123456789Z";
const WRONG: [&str; 6] = [
    "soon",
    "2026-12-23",
    "2026-12-23T17:00:00+02:00",
    "2026-02-30T17:00:00Z",
    "2026-12-23t17:00:00z",
    "2026-12-23T17:00:00.Z",
];

fn experiment(id: &str, registered: &str) -> NewExperiment {
    NewExperiment {
        experiment_id: id.into(),
        candidate_id: None,
        hypothesis: "η νέα εντολή λύνει περισσότερα".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts: 3,
        stopping_rule: "after 3 looks".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: registered.into(),
        verdict: None,
    }
}

fn arena_run(id: &str, experiment: &str, started: &str) -> NewArenaRun {
    NewArenaRun {
        arena_run_id: id.into(),
        experiment_id: Some(experiment.into()),
        purpose: "candidate".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        started_utc: started.into(),
        settings: json!({}),
        cache_state: "unknown".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    }
}

fn job(name: &str, next: &str) -> NewJob {
    NewJob {
        job_id: None,
        name: name.into(),
        trigger: json!({"kind": "once", "at_utc": "2026-12-24T06:00:00Z"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of(name),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: Some(next.into()),
    }
}

fn approval(nonce: &str, expires: &str) -> NewApproval {
    NewApproval {
        session_id: "session-one".into(),
        kind: ApprovalKind::ToolExec,
        summary: "Γράψε το src/lib.rs".into(),
        payload: json!({}),
        principal: "owner".into(),
        run_id: None,
        effect_kind: Some("file_write".into()),
        target: "src/lib.rs".into(),
        scopes: vec!["write".into()],
        policy_version: "policy-1".into(),
        nonce: nonce.into(),
        receipt_mac: "mac-placeholder".into(),
        expires_at_utc: expires.into(),
        base_revision: None,
    }
}

fn organ(last_used: &str) -> OrganReport {
    OrganReport {
        organ_id: "organ-one".into(),
        organ_kind: OrganKind::Toolpack,
        provenance: artifact_generated::OriginKind::Human,
        state: OrganState::Active,
        state_since_utc: last_used.into(),
        invocations_30d: 1,
        errors_30d: 0,
        avg_prompt_tokens: 120,
        avg_wall_ms: 40,
        last_used_utc: Some(last_used.into()),
        installed_sha256: common::hash_of("organ-one"),
    }
}

fn refused_at(result: Result<impl Sized, LedgerError>, path: &str, given: &str) {
    match result.map(|_| ()) {
        Err(LedgerError::ContractRule { path: at, message }) => {
            assert_eq!(at, path, "{given}");
            assert!(message.contains("UTC"), "{message}");
        }
        other => panic!("{path} {given}: {other:?}"),
    }
}

#[test]
fn a_time_of_the_contract_form_is_stored_in_the_one_form_of_the_ledger() {
    let (home, ledger) = common::fresh();
    common::seed_session(&home, "session-one");
    let stored = arena::register(&ledger, &experiment("exp-one", SHORT)).unwrap();
    assert_eq!(
        stored.registered_utc,
        ledger.now(),
        "the ledger has seen it"
    );
    let run = arena::record_run(&ledger, &arena_run("run-one", "exp-one", LATER)).unwrap();
    assert_eq!(run.started_utc, "2026-12-23T18:30:00.123Z");
    let registered = cron::register(&ledger, &job("πρωινό", SHORT)).unwrap();
    assert_eq!(
        registered.next_run_utc.as_deref(),
        Some("2026-12-23T17:00:00.000Z")
    );
    let asked =
        approvals::request(&ledger, &approval("nonce-one", "2099-01-01T00:00:00Z")).unwrap();
    assert_eq!(asked.expires_at_utc, "2099-01-01T00:00:00.000Z");
    assert!(telemetry::query(&ledger, None, SHORT, 10).is_ok());
    assert!(telemetry::gaps(&ledger, LONG).is_ok());
    let mut contract = common::contract(
        "run-one",
        "session-one",
        "Διόρθωσε το τεστ",
        &[("check-one", true)],
    );
    contract.deadline_utc = Some(UtcTime("2027-12-23T09:00:00Z".into()));
    let run = runs::submit(
        &ledger,
        SubmitRun {
            key: CommandKey {
                principal: "owner".into(),
                command_id: "cmd-one".into(),
            },
            contract,
            parent_run_id: None,
        },
    );
    assert_eq!(
        run.unwrap().value.deadline_utc.as_deref(),
        Some("2027-12-23T09:00:00.000Z")
    );
    organs::record(&ledger, &organ(SHORT)).unwrap();
    let stored = organs::get(&ledger, "organ-one").unwrap();
    assert_eq!(
        stored.last_used_utc.as_deref(),
        Some("2026-12-23T17:00:00.000Z")
    );
    assert_eq!(stored.state_since_utc, "2026-12-23T17:00:00.000Z");
}

#[test]
fn a_message_is_due_at_its_time_whatever_form_the_time_was_given_in() {
    let (_home, ledger) = common::fresh();
    let (message, _) = outbox::enqueue(&ledger, "vault", "key-one", &json!({}), SHORT).unwrap();
    assert_eq!(message.next_retry_utc, "2026-12-23T17:00:00.000Z");
    let due = |now: &str| outbox::due(&ledger, now, 10).unwrap().len();
    assert_eq!(due("2026-12-23T16:59:59.999Z"), 0);
    assert_eq!(due("2026-12-23T17:00:00.000Z"), 1);
    let failed = outbox::fail(
        &ledger,
        &message.outbox_id,
        "no network",
        "2026-12-23T18:00:00Z",
        3,
    );
    assert_eq!(failed.unwrap().next_retry_utc, "2026-12-23T18:00:00.000Z");
    assert_eq!(due("2026-12-23T17:59:59.999Z"), 0);
    assert_eq!(due("2026-12-23T18:00:00Z"), 1);
}

#[test]
fn a_text_that_is_no_utc_time_is_refused_with_its_member() {
    let (home, ledger) = common::fresh();
    common::seed_session(&home, "session-one");
    for wrong in WRONG {
        refused_at(
            arena::register(&ledger, &experiment("exp-one", wrong)),
            "/registered_utc",
            wrong,
        );
        refused_at(
            arena::record_run(&ledger, &arena_run("run-one", "exp-one", wrong)),
            "/started_utc",
            wrong,
        );
        refused_at(
            cron::register(&ledger, &job("πρωινό", wrong)),
            "/next_run_utc",
            wrong,
        );
        refused_at(
            approvals::request(&ledger, &approval("nonce-one", wrong)),
            "/expires_at_utc",
            wrong,
        );
        refused_at(
            telemetry::query(&ledger, None, wrong, 10),
            "/since_utc",
            wrong,
        );
        refused_at(telemetry::gaps(&ledger, wrong), "/since_utc", wrong);
        refused_at(
            organs::record(&ledger, &organ(wrong)),
            "/state_since_utc",
            wrong,
        );
        let mut used = organ(SHORT);
        used.last_used_utc = Some(wrong.into());
        refused_at(organs::record(&ledger, &used), "/last_used_utc", wrong);
        refused_at(
            outbox::enqueue(&ledger, "vault", "key-one", &json!({}), wrong),
            "/next_retry_utc",
            wrong,
        );
    }
}
