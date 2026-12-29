//! The account of each organ (plan §9.3, §10.7): what is written, what a pin protects, and what counts as real use.
#![allow(clippy::unwrap_used, clippy::panic)]

mod common;

use common::{START_MS, fresh, fresh_clocked, hash_of, open_at};
use harness_ledger::Ledger;
use harness_ledger::evolution::organs::{self, OrganReport, OrganUse};
use harness_ledger::telemetry::{self, EventKind, NewTelemetry};
use harness_protocol::contracts_generated::artifact_generated::OriginKind;
use harness_protocol::contracts_generated::organ_generated::{OrganKind, OrganState};
use serde_json::{Value, json};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn report(id: &str) -> OrganReport {
    OrganReport {
        organ_id: id.into(),
        organ_kind: OrganKind::SkillHook,
        provenance: OriginKind::Human,
        state: OrganState::Active,
        state_since_utc: "2026-12-01T10:00:00.000Z".into(),
        invocations_30d: 0,
        errors_30d: 0,
        avg_prompt_tokens: 120,
        avg_wall_ms: 40,
        last_used_utc: None,
        installed_sha256: hash_of(id),
    }
}

fn pin(ledger: &Ledger, id: &str, pinned: bool) -> harness_ledger::Result<organs::OrganMetrics> {
    ledger.write(|tx| organs::pin_in(tx, id, pinned))
}

#[test]
fn an_account_is_written_again_and_again_and_keeps_its_pin() {
    let (_home, ledger) = fresh();
    let first = organs::record(&ledger, &report("skill.a")).unwrap();
    assert!(!first.pinned);
    assert_eq!(first, organs::get(&ledger, "skill.a").unwrap());
    assert!(pin(&ledger, "skill.a", true).unwrap().pinned);
    let mut later = report("skill.a");
    later.organ_kind = OrganKind::Automation;
    later.provenance = OriginKind::Harness;
    later.state = OrganState::Stale;
    later.state_since_utc = "2026-12-20T10:00:00Z".into();
    later.invocations_30d = 7;
    later.errors_30d = 2;
    later.avg_prompt_tokens = 300;
    later.avg_wall_ms = 900;
    later.last_used_utc = Some("2026-12-19T10:00:00Z".into());
    later.installed_sha256 = hash_of("another version");
    let stored = organs::record(&ledger, &later).unwrap();
    let expected = json!({"organ_id": "skill.a", "organ_kind": "automation", "provenance": "harness", "state": "stale",
        "state_since_utc": "2026-12-20T10:00:00.000Z", "pinned": true, "invocations_30d": 7, "errors_30d": 2,
        "avg_prompt_tokens": 300, "avg_wall_ms": 900, "last_used_utc": "2026-12-19T10:00:00.000Z",
        "installed_sha256": hash_of("another version"), "state_before": "active"});
    assert_eq!(serde_json::to_value(&stored).unwrap(), expected);
    assert_eq!(organs::get(&ledger, "skill.a").unwrap(), stored);
    assert!(!pin(&ledger, "skill.a", false).unwrap().pinned);
}

/// "It came back on this day" can only be said when somebody still knows that it was away before that day.
#[test]
fn an_account_keeps_the_state_that_it_had_before() {
    let (_home, ledger) = fresh();
    let write = |state: OrganState, day: u8| {
        let since = format!("2026-12-{day:02}T10:00:00.000Z");
        let stored = organs::record(
            &ledger,
            &OrganReport {
                state,
                state_since_utc: since.clone(),
                invocations_30d: i64::from(day),
                ..report("tool.a")
            },
        )
        .unwrap();
        assert_eq!((stored.state, &stored.state_since_utc), (state, &since));
        assert_eq!(stored, organs::get(&ledger, "tool.a").unwrap());
        stored.state_before
    };
    // A new account has had no other state, and its numbers alone change nothing about that.
    assert_eq!(write(OrganState::Active, 1), None);
    assert_eq!(write(OrganState::Active, 1), None);
    assert_eq!(write(OrganState::Archived, 5), Some(OrganState::Active));
    assert_eq!(write(OrganState::Archived, 5), Some(OrganState::Active));
    assert_eq!(write(OrganState::Active, 9), Some(OrganState::Archived));
    assert_eq!(write(OrganState::Active, 9), Some(OrganState::Archived));
    assert!(pin(&ledger, "tool.a", true).unwrap().state_before == Some(OrganState::Archived));
    // A new version of a part that is in use begins its days again. It was not away before them.
    assert_eq!(write(OrganState::Active, 12), Some(OrganState::Active));
    // The other accounts have their own.
    let other = organs::record(&ledger, &report("tool.b")).unwrap();
    assert_eq!(other.state_before, None);
}

/// The ledger of an older program has accounts without this word. They stay, and nobody guesses it.
#[test]
fn an_account_from_before_says_that_nobody_knows_the_state_before() {
    let (home, ledger) = fresh();
    organs::record(&ledger, &report("tool.old")).unwrap();
    drop(ledger);
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute_batch(
        "ALTER TABLE organ_metrics DROP COLUMN state_before;
         ALTER TABLE budget_entries DROP COLUMN key_name;
         DELETE FROM schema_migrations WHERE version >= 25;
         PRAGMA user_version = 24;",
    )
    .unwrap();
    drop(raw);
    let ledger = open_at(&home.ledger_path());
    assert_eq!(ledger.schema_version().unwrap(), 26);
    let old = organs::get(&ledger, "tool.old").unwrap();
    assert_eq!((old.state, old.state_before), (OrganState::Active, None));
    let away = OrganReport {
        state: OrganState::Disabled,
        state_since_utc: "2026-12-20T10:00:00Z".into(),
        ..report("tool.old")
    };
    let stored = organs::record(&ledger, &away).unwrap();
    assert_eq!(stored.state_before, Some(OrganState::Active));
}

#[test]
fn a_pinned_organ_is_never_put_away() {
    let (_home, ledger) = fresh();
    organs::record(&ledger, &report("skill.kept")).unwrap();
    organs::check_free(&ledger, "skill.kept").unwrap();
    pin(&ledger, "skill.kept", true).unwrap();
    for state in [OrganState::Archived, OrganState::Disabled] {
        let away = OrganReport {
            state,
            ..report("skill.kept")
        };
        let refused = organs::record(&ledger, &away).unwrap_err();
        assert_eq!(refused.code(), "ERR_CONTRACT_RULE");
        assert!(refused.to_string().contains("pinned"), "{refused}");
    }
    assert_eq!(
        organs::check_free(&ledger, "skill.kept")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        organs::get(&ledger, "skill.kept").unwrap().state,
        OrganState::Active
    );
    let stale = OrganReport {
        state: OrganState::Stale,
        ..report("skill.kept")
    };
    assert_eq!(
        organs::record(&ledger, &stale).unwrap().state,
        OrganState::Stale
    );
    pin(&ledger, "skill.kept", false).unwrap();
    let away = OrganReport {
        state: OrganState::Archived,
        ..report("skill.kept")
    };
    assert_eq!(
        organs::record(&ledger, &away).unwrap().state,
        OrganState::Archived
    );
    organs::check_free(&ledger, "never.seen").unwrap();
}

#[test]
fn an_account_that_does_not_fit_is_refused() {
    let (_home, ledger) = fresh();
    let refused = |change: &dyn Fn(&mut OrganReport)| {
        let mut wrong = report("skill.a");
        change(&mut wrong);
        organs::record(&ledger, &wrong).unwrap_err().code()
    };
    assert_ne!(refused(&|it| it.organ_id = "../up".into()), "ERR_INTERNAL");
    assert_eq!(
        refused(&|it| it.installed_sha256 = "abc".into()),
        "ERR_CONTRACT_RULE"
    );
    let below: [&dyn Fn(&mut OrganReport); 4] = [
        &|it| it.invocations_30d = -1,
        &|it| it.errors_30d = -1,
        &|it| it.avg_prompt_tokens = -1,
        &|it| it.avg_wall_ms = -1,
    ];
    for change in below {
        assert_eq!(refused(change), "ERR_CONTRACT_RULE");
    }
    assert_eq!(
        organs::get(&ledger, "skill.a").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        pin(&ledger, "skill.a", true).unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn accounts_come_in_pages_by_their_name() {
    let (_home, ledger) = fresh();
    for id in ["skill.c", "skill.a", "skill.b"] {
        organs::record(&ledger, &report(id)).unwrap();
    }
    let page = organs::list(&ledger, 2, None).unwrap();
    let names: Vec<_> = page.items.iter().map(|it| it.organ_id.as_str()).collect();
    assert_eq!(names, ["skill.a", "skill.b"]);
    let last = organs::list(&ledger, 2, page.next_cursor.as_deref()).unwrap();
    assert_eq!(last.items.len(), 1);
    assert_eq!(last.items[0], organs::get(&ledger, "skill.c").unwrap());
    assert_eq!(last.next_cursor, None);
    assert!(organs::list(&ledger, 0, None).is_err());
}

fn happened(ledger: &Ledger, origin: &str, kind: EventKind, wall_ms: Option<i64>, organs: Value) {
    let event = NewTelemetry {
        origin_id: origin.into(),
        session_hash: hash_of("session"),
        project_id: Some("proj-alpha".into()),
        model_id: "model-x".into(),
        provider_id: "local".into(),
        kind,
        failure_class: None,
        gap_signature: None,
        artifact_versions: json!({}),
        prompt_tokens: None,
        cached_tokens: None,
        completion_tokens: None,
        predicted_tokens: None,
        wall_ms,
        ttft_ms: None,
        decode_tps: None,
        metadata: json!({"organs": organs}),
    };
    telemetry::record(ledger, &event).unwrap();
}

fn used(names: &[(&str, i64)]) -> Value {
    let used = names
        .iter()
        .map(|(name, tokens)| json!({"part_id": name, "tokens": tokens}));
    json!({ "used": used.collect::<Vec<_>>() })
}

fn usage_since(ledger: &Ledger, since: &str) -> Vec<OrganUse> {
    organs::usage(ledger, since).unwrap()
}

#[test]
fn use_is_counted_from_the_work_of_a_person_or_of_a_job_and_from_nothing_else() {
    let (_home, ledger, clock) = fresh_clocked();
    clock.set(START_MS - 20 * DAY_MS);
    happened(
        &ledger,
        "cron_run",
        EventKind::TaskDone,
        Some(100),
        used(&[("skill.a", 100)]),
    );
    clock.set(START_MS - 10 * DAY_MS);
    happened(
        &ledger,
        "user",
        EventKind::TaskFail,
        Some(300),
        used(&[("skill.a", 201), ("skill.b", 50)]),
    );
    happened(
        &ledger,
        "user",
        EventKind::UserCorrection,
        None,
        json!({"wrong": ["skill.a"], "missed": ["skill.b"]}),
    );
    // Runs that had it at hand and did not need it. One that has used it counts once, whatever else it says.
    let idle = json!({"used": [{"part_id": "skill.a", "tokens": null}], "offered": ["skill.a", "skill.c", "skill.c", 7]});
    happened(&ledger, "user", EventKind::TaskDone, None, idle);
    happened(
        &ledger,
        "user",
        EventKind::ToolError,
        None,
        json!({"offered": ["skill.c"]}),
    );
    for origin in [
        "eval_run",
        "evolve_trial",
        "growth_trial",
        "curator_job",
        "replay",
        "test",
    ] {
        happened(
            &ledger,
            origin,
            EventKind::TaskDone,
            Some(1),
            used(&[("skill.a", 9), ("skill.trial", 9)]),
        );
        happened(
            &ledger,
            origin,
            EventKind::TaskDone,
            Some(1),
            json!({"used": [], "offered": ["skill.c", "skill.trial"]}),
        );
    }
    // A tool that failed in between is no end of a run, so nothing is counted twice.
    happened(
        &ledger,
        "user",
        EventKind::ToolError,
        Some(5),
        used(&[("skill.a", 7)]),
    );
    clock.set(START_MS);
    let found = usage_since(&ledger, "2026-11-23T18:00:00Z");
    let expected = json!([
        {"organ_id": "skill.a", "uses": 3, "errors": 1, "wrong": 1, "missed": 0, "offered": 3, "avg_prompt_tokens": 151, "avg_wall_ms": 200,
         "last_used_utc": "2026-12-13T18:00:00.000Z", "last_used_by_cron_utc": "2026-12-03T18:00:00.000Z"},
        {"organ_id": "skill.b", "uses": 1, "errors": 1, "wrong": 0, "missed": 1, "offered": 1, "avg_prompt_tokens": 50, "avg_wall_ms": 300,
         "last_used_utc": "2026-12-13T18:00:00.000Z", "last_used_by_cron_utc": null},
        {"organ_id": "skill.c", "uses": 0, "errors": 0, "wrong": 0, "missed": 0, "offered": 1, "avg_prompt_tokens": null,
         "avg_wall_ms": null, "last_used_utc": null, "last_used_by_cron_utc": null},
    ]);
    assert_eq!(serde_json::to_value(&found).unwrap(), expected);
    let recent = usage_since(&ledger, "2026-12-08T18:00:00Z");
    assert_eq!(
        (recent[0].uses, recent[0].last_used_by_cron_utc.as_deref()),
        (2, None)
    );
    assert_eq!(usage_since(&ledger, "2026-12-18T18:00:00Z"), []);
}

/// The ledger refuses a member of the metadata that is named like a credential. The name of a part is a value there, so it can be any.
#[test]
fn a_part_may_have_a_name_that_sounds_like_a_credential() {
    let (_home, ledger) = fresh();
    let organs = used(&[("skill.api-key-rotation", 210), ("skill.password", 4)]);
    happened(&ledger, "user", EventKind::TaskDone, None, organs);
    let found = usage_since(&ledger, "2026-12-22T18:00:00Z");
    let ids: Vec<_> = found.iter().map(|one| one.organ_id.as_str()).collect();
    assert_eq!(ids, ["skill.api-key-rotation", "skill.password"]);
}

#[test]
fn a_report_of_use_in_another_form_counts_for_nothing_and_breaks_nothing() {
    let (_home, ledger) = fresh();
    for wrong in [
        json!("skill.a"),
        json!(["skill.a"]),
        json!({"used": "skill.a"}),
        json!({"used": {"skill.a": 100}}),
        json!({"used": [null, 7, "skill.a", {"tokens": 3}, {"part_id": 5, "tokens": 3}]}),
        json!({"used": null, "wrong": {"x": "skill.a"}, "missed": [1, null, ["skill.a"]]}),
        json!({"offered": "skill.a"}),
        json!({"offered": {"x": "skill.a"}}),
        json!({"offered": [null, 7, ["skill.a"], {"part_id": "skill.a"}]}),
        json!({}),
    ] {
        happened(&ledger, "user", EventKind::TaskDone, None, wrong);
    }
    let names: Vec<String> = usage_since(&ledger, "2026-12-22T18:00:00Z")
        .into_iter()
        .map(|it| it.organ_id)
        .collect();
    assert_eq!(names, Vec::<String>::new());
    happened(
        &ledger,
        "user",
        EventKind::TaskDone,
        None,
        json!({"used": [{"part_id": "skill.a", "tokens": -4}]}),
    );
    let found = usage_since(&ledger, "2026-12-22T18:00:00Z");
    assert_eq!(
        (
            found[0].uses,
            found[0].avg_prompt_tokens,
            found[0].avg_wall_ms
        ),
        (1, None, None)
    );
}
