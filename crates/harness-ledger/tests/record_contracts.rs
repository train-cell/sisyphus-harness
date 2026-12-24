//! What a caller gives is checked against the contract of the record before it is kept. Without this, one job with an
//! empty name made every later list of jobs fail, because the list answers with the contract and the job did not fit.
#![allow(clippy::unwrap_used, clippy::panic)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Home;
use harness_ledger::arena::{self, NewArenaRun, NewExperiment, NewResult, Usage};
use harness_ledger::cron::{
    self, Ending, HistoryQuery, MissedRunPolicy, Moment, NewJob, OriginKind,
};
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::evolution::ideas::{self, IdeaState};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::profiles::{self, Staging};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::{Ledger, LedgerError, lists};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use harness_protocol::contracts_generated::run_generated::{RunMode, Surface};
use serde_json::{Map, json};

const NOW: &str = "2026-12-23T18:00:00.000Z";

/// The member that a refusal names. A contract that does not hold and a rule that does not hold both name one.
fn member<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> String {
    match result {
        Err(LedgerError::Schema { path, .. } | LedgerError::ContractRule { path, .. }) => path,
        other => panic!("a refusal with its member is expected: {other:?}"),
    }
}

fn count(home: &Home, table: &str) -> i64 {
    rusqlite::Connection::open(home.ledger_path())
        .unwrap()
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

fn job(name: &str) -> NewJob {
    NewJob {
        job_id: None,
        name: name.into(),
        trigger: json!({"kind": "cron_expression", "expression": "0 2 * * *"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of("blueprint"),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: None,
    }
}

#[test]
fn a_job_that_its_contract_refuses_is_not_kept_and_the_list_still_answers() {
    let (home, ledger) = common::fresh();
    let planned = NewJob {
        next_run_utc: Some(NOW.into()),
        ..job("πρωινό")
    };
    let good = cron::register(&ledger, &planned).unwrap();
    for (wrong, at) in [
        (job(""), "/name"),
        (
            NewJob {
                job_id: Some("not an id".into()),
                ..job("a")
            },
            "/job_id",
        ),
        (
            NewJob {
                timezone: "+2".into(),
                ..job("b")
            },
            "/timezone",
        ),
        (
            NewJob {
                trigger: json!({"kind": "sometimes"}),
                ..job("c")
            },
            "/trigger",
        ),
        (
            NewJob {
                blueprint_sha256: "abc".into(),
                ..job("d")
            },
            "/blueprint_sha256",
        ),
        (
            NewJob {
                quiet_hours: Some(json!("night")),
                ..job("e")
            },
            "/quiet_hours",
        ),
    ] {
        let found = member(cron::register(&ledger, &wrong));
        assert!(found.starts_with(at), "{at}: {found}");
    }
    assert_eq!(count(&home, "cron_jobs"), 1);
    assert_eq!(
        lists::cron_jobs(&ledger, 10, None).unwrap().items,
        std::slice::from_ref(&good)
    );
    let moment = Moment {
        job_id: good.job_id.clone(),
        scheduled_utc: NOW.into(),
        at_utc: NOW.into(),
        next_run_utc: None,
        answers_utc: None,
        summary: Map::new(),
    };
    // Unknown is null, never zero: a job that still runs has used an unknown number of tokens.
    let running = cron::begin(&ledger, &moment).unwrap();
    assert_eq!(running.tokens_used, None);
    let negative = Ending {
        job_id: good.job_id.clone(),
        scheduled_utc: NOW.into(),
        lease_epoch: 0,
        status: CronStatus::Succeeded,
        at_utc: NOW.into(),
        tokens_used: Some(-1),
        delivery_status: None,
        summary: Map::new(),
    };
    assert_eq!(member(cron::end(&ledger, &negative)), "/tokens_used");
    let state = Ending {
        tokens_used: None,
        delivery_status: Some("Στάλθηκε".into()),
        ..negative
    };
    assert_eq!(member(cron::end(&ledger, &state)), "/delivery_status");
    let query = HistoryQuery {
        job_id: good.job_id.clone(),
        status: None,
        before_utc: None,
        limit: 1,
    };
    assert_eq!(
        cron::history(&ledger, &query).unwrap(),
        [running],
        "a refused end changes nothing"
    );
}

#[test]
fn an_idea_and_a_profile_that_their_contracts_refuse_are_not_kept() {
    let (home, ledger) = common::fresh();
    let add = |source: &str, version, license, summary: &str| {
        ideas::add(&ledger, source, version, license, summary)
    };
    let source = "https://example.com/idea";
    let long = "ι".repeat(2001);
    for (result, at) in [
        (add(source, None, None, ""), "/summary"),
        (add(source, None, None, &long), "/summary"),
        (add("https://", None, None, "x"), "/source_url"),
        (add(source, Some(""), None, "x"), "/source_version"),
        (add(source, None, Some("MIT\n"), "x"), "/license"),
    ] {
        assert_eq!(member(result), at);
    }
    let card = add(source, None, None, "μια ιδέα").unwrap();
    let reason = ideas::move_to(&ledger, &card.idea_id, IdeaState::Rejected, Some(""), None);
    assert_eq!(member(reason), "/reason");
    assert_eq!(lists::ideas(&ledger, 10, None).unwrap().items, [card]);
    assert_eq!(count(&home, "idea_cards"), 1);

    let staging = Staging {
        profile_id: "profile-one".into(),
        model_id: "model-one".into(),
        model_version: String::new(),
        settings: json!({}),
        expected: None,
    };
    assert_eq!(member(profiles::stage(&ledger, &staging)), "/model_version");
    let flag = FlagSetting {
        flag_id: "lab.flag".into(),
        model_id: "*".into(),
        value: json!({"kind": "switch", "value": "yes"}),
        default_value: json!({"kind": "switch", "value": false}),
        proven_benefit: false,
        evidence_run_id: None,
        expected: None,
    };
    let found = member(flags::set(&ledger, &flag));
    assert!(found.starts_with("/value"), "{found}");
    assert_eq!(
        (
            count(&home, "model_profiles"),
            count(&home, "feature_flags")
        ),
        (0, 0)
    );
}

#[test]
fn an_experiment_a_run_and_an_attempt_that_their_contracts_refuse_are_not_kept() {
    let (home, ledger) = common::fresh();
    let experiment = NewExperiment {
        experiment_id: "exp-one".into(),
        candidate_id: None,
        hypothesis: "Βοηθά".into(),
        primary_outcome: "solved".into(),
        margin: 0.05,
        max_attempts: 3,
        stopping_rule: "all tasks".into(),
        scorer_sha256: common::hash_of("scorer"),
        registered_utc: NOW.into(),
        verdict: None,
    };
    let run = NewArenaRun {
        arena_run_id: "arena-one".into(),
        experiment_id: None,
        purpose: "noise".into(),
        arm: "harness 0.1.0".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: common::hash_of("suite"),
        settings: json!({}),
        cache_state: "cold".into(),
        started_utc: NOW.into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    };
    let attempt = NewResult {
        task_id: "task-one".into(),
        repetition: 0,
        attempt: 1,
        isolation: None,
        outcome: "solved".into(),
        turns: None,
        tool_errors: None,
        wall_ms: None,
        evidence_sha256: common::hash_of("evidence"),
        usage: Usage {
            input_uncached_tokens: None,
            input_cached_tokens: None,
            cache_write_tokens: None,
            output_tokens: None,
            reasoning_tokens: None,
            cost_usd: None,
            cost_source: None,
        },
    };
    let wrong = NewExperiment {
        experiment_id: "not an id".into(),
        ..experiment.clone()
    };
    assert_eq!(member(arena::register(&ledger, &wrong)), "/experiment_id");
    let wrong = NewExperiment {
        margin: -0.1,
        ..experiment
    };
    assert_eq!(member(arena::register(&ledger, &wrong)), "/margin");
    let wrong = NewArenaRun {
        purpose: "fun".into(),
        ..run.clone()
    };
    assert_eq!(member(arena::record_run(&ledger, &wrong)), "/purpose");
    let mut inner = run.clone();
    inner.attempts = vec![NewResult {
        repetition: -1,
        ..attempt.clone()
    }];
    assert_eq!(
        member(arena::record_run(&ledger, &inner)),
        "/attempts/0/repetition"
    );
    assert_eq!(
        (count(&home, "experiments"), count(&home, "arena_runs")),
        (0, 0)
    );
    arena::record_run(&ledger, &run).unwrap();
    let wrong = NewResult {
        wall_ms: Some(-5),
        ..attempt.clone()
    };
    assert_eq!(
        member(arena::record_result(&ledger, "arena-one", &wrong)),
        "/wall_ms"
    );
    let wrong = NewResult {
        evidence_sha256: "abc".into(),
        ..attempt
    };
    let found = member(arena::record_result(&ledger, "arena-one", &wrong));
    assert_eq!(found, "/evidence_sha256");
    assert_eq!(count(&home, "arena_results"), 0);
}

/// An ID that no contract can name would make a session that no run can use.
#[test]
fn a_session_and_an_entry_have_ids_that_the_contracts_can_name() {
    let (home, ledger) = common::fresh();
    let session = |id: Option<&str>, project: Option<&str>| NewSession {
        session_id: id.map(str::to_owned),
        surface: Surface::Tui,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: project.map(str::to_owned),
        repo_root: None,
        worktree_path: None,
        git_branch: None,
    };
    let create = |ledger: &Ledger, id, project| sessions::create(ledger, &session(id, project));
    assert_eq!(member(create(&ledger, Some(""), None)), "/session_id");
    assert_eq!(
        member(create(&ledger, Some("συνεδρία"), None)),
        "/session_id"
    );
    assert_eq!(member(create(&ledger, None, Some("a/b"))), "/project_id");
    let made = create(&ledger, Some("session-one"), Some("project-one")).unwrap();
    let fork = sessions::fork(&ledger, &made.session_id, 0, Some("a b".into()));
    assert_eq!(member(fork), "/new_id");
    assert_eq!(count(&home, "sessions"), 1);
    let entry = NewEntry {
        entry_id: Some("no/id".into()),
        session_id: "session-one".into(),
        parent_entry_id: None,
        turn_index: 0,
        role: "user".into(),
        body: "Γεια".into(),
        project_id: None,
    };
    assert_eq!(member(entries::append(&ledger, &entry)), "/entry_id");
    let entry = NewEntry {
        entry_id: None,
        turn_index: -1,
        ..entry
    };
    assert_eq!(member(entries::append(&ledger, &entry)), "/turn_index");
    assert_eq!(count(&home, "session_entries"), 0);
}
