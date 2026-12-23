//! Lists of the registries, with a limit and a cursor: cron jobs, feature flags, model profiles, idea cards,
//! probationary notes. Also the memory index sync: orphaned index rows are removed and unindexed notes are
//! reported, since the ledger keeps no note bodies.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::cron::{self, MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::evolution::ideas;
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::lists;
use harness_ledger::memory::{self, Layer, NoteDraft};
use harness_ledger::profiles;
use serde_json::json;

fn job(name: &str) -> NewJob {
    NewJob {
        job_id: None,
        name: name.into(),
        trigger: serde_json::json!({"kind": "cron_expression", "expression": "30 0 * * *"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of(name),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: serde_json::json!([]),
        next_run_utc: None,
    }
}

fn note(path: &str, probation: bool) -> NoteDraft {
    NoteDraft {
        rel_path: path.into(),
        project_id: "project-one".into(),
        layer: Layer::Semantic,
        title: "Σημείωση".into(),
        body: "κείμενο της σημείωσης".into(),
        tags: vec![],
        valid_from: "2026-12-23T18:00:00.000Z".into(),
        pinned: false,
        ai_visible: true,
        probation,
        origin_id: "user".into(),
        evidence: vec![],
        confidence: 0.8,
    }
}

#[test]
fn cron_jobs_are_listed_in_pages_with_a_cursor() {
    let (_home, ledger) = fresh();
    for name in ["alpha", "beta", "gamma"] {
        cron::register(&ledger, &job(name)).unwrap();
    }
    let first = lists::cron_jobs(&ledger, 2, None).unwrap();
    assert_eq!(first.items.len(), 2);
    let cursor = first
        .next_cursor
        .clone()
        .expect("a cursor when more remain");
    let second = lists::cron_jobs(&ledger, 2, Some(&cursor)).unwrap();
    assert_eq!(second.items.len(), 1, "the rest of the jobs");
    assert!(second.next_cursor.is_none(), "no cursor at the end");
    let mut seen: Vec<String> = first
        .items
        .iter()
        .chain(&second.items)
        .map(|j| j.job_id.clone())
        .collect();
    seen.sort();
    seen.dedup();
    assert_eq!(seen.len(), 3, "every job once");
}

#[test]
fn a_limit_outside_one_to_two_hundred_is_refused_with_its_path() {
    let (_home, ledger) = fresh();
    for limit in [0_u32, 201] {
        let error = lists::cron_jobs(&ledger, limit, None).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "limit {limit}");
    }
}

#[test]
fn feature_flags_are_listed_by_flag_and_model_with_a_cursor() {
    let (_home, ledger) = fresh();
    for (flag, model) in [("stream", "*"), ("stream", "model-b"), ("tokens", "*")] {
        flags::set(
            &ledger,
            &FlagSetting {
                flag_id: flag.into(),
                model_id: model.into(),
                value: switch(true),
                default_value: switch(false),
                expected: None,
                proven_benefit: false,
                evidence_run_id: None,
            },
        )
        .unwrap();
    }
    let first = lists::flags(&ledger, 2, None).unwrap();
    assert_eq!(first.items.len(), 2);
    let cursor = first.next_cursor.expect("more flags remain");
    let second = lists::flags(&ledger, 2, Some(&cursor)).unwrap();
    assert_eq!(second.items.len(), 1);
    assert!(second.next_cursor.is_none());
    assert_eq!(second.items[0].flag_id, "tokens");
}

#[test]
fn model_profiles_and_idea_cards_are_listed_in_pages() {
    let (_home, ledger) = fresh();
    for id in ["profile-a", "profile-b"] {
        profiles::stage(&ledger, &staging(id, &json!({ "ctx": 8192 }), None)).unwrap();
    }
    let page = lists::profiles(&ledger, 1, None).unwrap();
    assert_eq!(page.items.len(), 1);
    let rest = lists::profiles(&ledger, 1, page.next_cursor.as_deref()).unwrap();
    assert_eq!(rest.items.len(), 1);
    assert_ne!(rest.items[0].profile_id, page.items[0].profile_id);

    ideas::add(&ledger, "https://example.org/a", None, None, "σύνοψη πρώτη").unwrap();
    ideas::add(
        &ledger,
        "https://example.org/b",
        None,
        None,
        "σύνοψη δεύτερη",
    )
    .unwrap();
    let cards = lists::ideas(&ledger, 10, None).unwrap();
    assert_eq!(cards.items.len(), 2);
    assert!(cards.next_cursor.is_none());
    assert!(
        cards
            .items
            .iter()
            .any(|card| card.summary == "σύνοψη δεύτερη")
    );
}

#[test]
fn only_the_probationary_notes_of_the_project_are_listed() {
    let (_home, ledger) = fresh();
    memory::upsert(&ledger, &note("notes/kept.md", false)).unwrap();
    let waiting = memory::upsert(&ledger, &note("notes/waiting.md", true)).unwrap();
    let mut other = note("notes/other.md", true);
    other.project_id = "project-two".into();
    memory::upsert(&ledger, &other).unwrap();
    let page = lists::probation(&ledger, "project-one", 10, None).unwrap();
    assert_eq!(
        page.items
            .iter()
            .map(|n| n.note_id.clone())
            .collect::<Vec<_>>(),
        vec![waiting.note_id]
    );
}

#[test]
fn the_index_sync_removes_an_orphaned_row_and_reports_an_unindexed_note() {
    let (home, ledger) = fresh();
    let kept = memory::upsert(&ledger, &note("notes/a.md", false)).unwrap();
    let gone = memory::upsert(&ledger, &note("notes/b.md", false)).unwrap();
    let synced = memory::index_sync(&ledger, "project-one").unwrap();
    assert_eq!(
        (synced.indexed, synced.removed, synced.unindexed.len()),
        (2, 0, 0)
    );
    drop(ledger);
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    connection
        .execute(
            "DELETE FROM memory_notes WHERE note_id = ?1",
            [&gone.note_id],
        )
        .unwrap();
    connection
        .execute("DELETE FROM memory_fts WHERE note_id = ?1", [&kept.note_id])
        .unwrap();
    drop(connection);
    let ledger = common::open_at(&home.ledger_path());
    let after = memory::index_sync(&ledger, "project-one").unwrap();
    assert_eq!(after.removed, 1, "the row of the deleted note is removed");
    assert_eq!(
        after.unindexed,
        vec![kept.note_id],
        "the note without an index row is reported"
    );
}

fn staging(id: &str, settings: &serde_json::Value, expected: Option<&str>) -> profiles::Staging {
    profiles::Staging {
        profile_id: id.into(),
        model_id: "model-one".into(),
        model_version: "2026-12".into(),
        settings: settings.clone(),
        expected: expected.map(str::to_owned),
    }
}

fn switch(on: bool) -> serde_json::Value {
    serde_json::json!({"kind": "switch", "value": on})
}
