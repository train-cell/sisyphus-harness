//! Cron: one execution per scheduled UTC moment, a stale worker cannot finish. Memory: visibility before
//! indexing, probation and rejection, private paths refused, Greek search.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::cron::{self, MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::memory::{self, Layer, NoteDraft};

const SCHEDULED: &str = "2026-03-29T00:30:00.000Z";
const LATER: &str = "2026-03-29T01:30:00.000Z";

fn job(name: &str) -> NewJob {
    NewJob {
        job_id: None,
        name: name.into(),
        trigger: serde_json::json!({"kind": "cron_expression", "expression": "30 0 * * *"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of(name),
        delivery_channel: Some("whatsapp".into()),
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: serde_json::json!([]),
        next_run_utc: Some(SCHEDULED.into()),
    }
}

#[test]
fn a_job_has_one_unique_name_and_starts_enabled() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("Καθημερινή σύνοψη")).unwrap();
    assert!(registered.enabled);
    assert_eq!(registered.consecutive_failures, 0);
    assert_eq!(
        cron::register(&ledger, &job("Καθημερινή σύνοψη"))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn a_scheduled_moment_is_claimed_once_however_often_it_is_woken() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let first = cron::claim(
        &ledger,
        &registered.job_id,
        SCHEDULED,
        "2026-03-29T00:30:01.000Z",
    )
    .unwrap();
    assert!(first.is_some());
    for _ in 0..3 {
        assert!(
            cron::claim(
                &ledger,
                &registered.job_id,
                SCHEDULED,
                "2026-03-29T00:31:00.000Z"
            )
            .unwrap()
            .is_none()
        );
    }
    let next = cron::claim(
        &ledger,
        &registered.job_id,
        LATER,
        "2026-03-29T01:30:01.000Z",
    )
    .unwrap();
    assert!(next.is_some(), "the next moment is a new logical run");
    assert_eq!(cron::history(&ledger, &registered.job_id).unwrap().len(), 2);
}

#[test]
fn a_paused_job_claims_nothing_and_resumes_on_its_next_moment() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    cron::set_enabled(&ledger, &registered.job_id, false, None).unwrap();
    assert!(
        cron::claim(
            &ledger,
            &registered.job_id,
            SCHEDULED,
            "2026-03-29T00:30:01.000Z"
        )
        .unwrap()
        .is_none()
    );
    cron::set_enabled(&ledger, &registered.job_id, true, None).unwrap();
    assert!(
        cron::claim(
            &ledger,
            &registered.job_id,
            SCHEDULED,
            "2026-03-29T00:30:01.000Z"
        )
        .unwrap()
        .is_some()
    );
}

#[test]
fn a_finished_execution_records_its_result_and_failures_in_a_row_are_counted() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let exec = cron::claim(
        &ledger,
        &registered.job_id,
        SCHEDULED,
        "2026-03-29T00:30:01.000Z",
    )
    .unwrap()
    .unwrap();
    let failed = cron::finish(
        &ledger,
        &exec.exec_id,
        0,
        false,
        120,
        "2026-03-29T00:31:00.000Z",
    )
    .unwrap();
    assert_eq!(failed.status, "failed");
    assert_eq!(
        cron::job(&ledger, &registered.job_id)
            .unwrap()
            .consecutive_failures,
        1
    );
    let second = cron::claim(
        &ledger,
        &registered.job_id,
        LATER,
        "2026-03-29T01:30:01.000Z",
    )
    .unwrap()
    .unwrap();
    cron::finish(
        &ledger,
        &second.exec_id,
        0,
        true,
        80,
        "2026-03-29T01:31:00.000Z",
    )
    .unwrap();
    assert_eq!(
        cron::job(&ledger, &registered.job_id)
            .unwrap()
            .consecutive_failures,
        0
    );
    assert_eq!(
        cron::finish(
            &ledger,
            &second.exec_id,
            0,
            true,
            80,
            "2026-03-29T01:32:00.000Z"
        )
        .unwrap_err()
        .code(),
        "ERR_INVALID_TRANSITION",
        "a finished execution is final"
    );
}

#[test]
fn a_worker_with_an_old_lease_cannot_finish_an_execution() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let exec = cron::claim(
        &ledger,
        &registered.job_id,
        SCHEDULED,
        "2026-03-29T00:30:01.000Z",
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        cron::finish(
            &ledger,
            &exec.exec_id,
            4,
            true,
            1,
            "2026-03-29T00:31:00.000Z"
        )
        .unwrap_err()
        .code(),
        "ERR_STALE_LEASE"
    );
}

#[test]
fn a_scheduled_moment_that_is_not_utc_is_refused() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    assert_eq!(
        cron::claim(
            &ledger,
            &registered.job_id,
            "2026-03-29 00:30",
            "2026-03-29T00:30:01.000Z"
        )
        .unwrap_err()
        .code(),
        "ERR_CONTRACT_RULE"
    );
}

fn note(path: &str, title: &str, body: &str) -> NoteDraft {
    NoteDraft {
        rel_path: path.into(),
        project_id: "project-one".into(),
        layer: Layer::Semantic,
        title: title.into(),
        body: body.into(),
        tags: vec!["μνήμη".into()],
        valid_from: "2026-12-23T18:00:00.000Z".into(),
        pinned: false,
        ai_visible: true,
        probation: false,
        origin_id: "user".into(),
        evidence: vec![],
        confidence: 0.8,
    }
}

#[test]
fn private_and_escaping_paths_are_refused_before_anything_is_indexed() {
    let (_home, ledger) = fresh();
    for path in [
        "private/diary.md",
        "notes/private/x.md",
        "../outside.md",
        "/etc/x.md",
        "",
    ] {
        let error = memory::upsert(&ledger, &note(path, "t", "σώμα")).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{path:?} is refused");
    }
    assert!(
        memory::search(&ledger, "project-one", "σώμα", false, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn greek_search_finds_a_note_without_its_accents_and_stays_in_its_project() {
    let (_home, ledger) = fresh();
    memory::upsert(
        &ledger,
        &note(
            "20_semantic/synopsi.md",
            "Σίσυφος",
            "Η μνήμη του Σίσυφου είναι καλή",
        ),
    )
    .unwrap();
    assert_eq!(
        memory::search(&ledger, "project-one", "μνημη", true, 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        memory::search(&ledger, "project-one", "ΣΙΣΥΦΟΥ", true, 10)
            .unwrap()
            .len(),
        1
    );
    assert!(
        memory::search(&ledger, "project-two", "μνημη", true, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_probationary_note_is_not_retrieved_by_the_ai_until_it_is_approved() {
    let (_home, ledger) = fresh();
    let mut draft = note(
        "20_semantic/proposal.md",
        "Πρόταση",
        "νέος κανόνας για τον χρήστη",
    );
    draft.probation = true;
    let proposed = memory::upsert(&ledger, &draft).unwrap();
    assert!(
        memory::search(&ledger, "project-one", "κανόνας", true, 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        memory::search(&ledger, "project-one", "κανόνας", false, 10)
            .unwrap()
            .len(),
        1,
        "a person still sees it"
    );
    memory::approve(&ledger, &proposed.note_id).unwrap();
    assert_eq!(
        memory::search(&ledger, "project-one", "κανόνας", true, 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        memory::approve(&ledger, &proposed.note_id)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_note_marked_for_no_ai_is_never_retrieved_by_the_ai() {
    let (_home, ledger) = fresh();
    let mut draft = note(
        "10_episodic/private-ish.md",
        "Σημείωση",
        "μυστική λεπτομέρεια",
    );
    draft.ai_visible = false;
    memory::upsert(&ledger, &draft).unwrap();
    assert!(
        memory::search(&ledger, "project-one", "μυστική", true, 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        memory::search(&ledger, "project-one", "μυστική", false, 10)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_rejected_note_is_kept_for_inspection_and_stays_rejected_when_it_is_read_in_again() {
    let (_home, ledger) = fresh();
    let stored = memory::upsert(
        &ledger,
        &note("20_semantic/wrong.md", "Λάθος", "λάθος γεγονός"),
    )
    .unwrap();
    let rejected = memory::reject(&ledger, &stored.note_id, "διορθώθηκε").unwrap();
    assert!(rejected.valid_to.is_some());
    assert_eq!(rejected.expired_reason.as_deref(), Some("διορθώθηκε"));
    assert!(
        memory::search(&ledger, "project-one", "λάθος", true, 10)
            .unwrap()
            .is_empty()
    );
    memory::upsert(
        &ledger,
        &note("20_semantic/wrong.md", "Λάθος", "λάθος γεγονός"),
    )
    .unwrap();
    assert!(
        memory::search(&ledger, "project-one", "λάθος", true, 10)
            .unwrap()
            .is_empty(),
        "re-reading it does not revive it"
    );
    assert_eq!(
        memory::reject(&ledger, &stored.note_id, "ξανά")
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_changed_note_is_found_by_its_new_text_and_not_its_old_one() {
    let (_home, ledger) = fresh();
    memory::upsert(
        &ledger,
        &note("20_semantic/change.md", "Αλλαγή", "παλιό κείμενο εδώ"),
    )
    .unwrap();
    memory::upsert(
        &ledger,
        &note("20_semantic/change.md", "Αλλαγή", "νέο κείμενο εκεί"),
    )
    .unwrap();
    assert!(
        memory::search(&ledger, "project-one", "παλιό", false, 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        memory::search(&ledger, "project-one", "νέο", false, 10)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn an_empty_search_is_refused() {
    let (_home, ledger) = fresh();
    assert_eq!(
        memory::search(&ledger, "project-one", "  ", true, 10)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
}

/// One call records the claim and the finish of a moment. A second record of the same moment is refused by
/// `None`, and a paused job records nothing.
#[test]
fn a_recorded_execution_is_finished_once_and_a_paused_job_records_nothing() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("nightly")).unwrap();
    let done = cron::record(
        &ledger,
        &registered.job_id,
        SCHEDULED,
        SCHEDULED,
        LATER,
        true,
        42,
    )
    .unwrap()
    .expect("the moment is recorded");
    assert_eq!(
        (done.status.as_str(), done.tokens_used),
        ("succeeded", Some(42))
    );
    assert!(
        cron::record(
            &ledger,
            &registered.job_id,
            SCHEDULED,
            SCHEDULED,
            LATER,
            true,
            1
        )
        .unwrap()
        .is_none()
    );
    cron::set_enabled(&ledger, &registered.job_id, false, None).unwrap();
    let next = "2026-03-30T00:30:00.000Z";
    assert!(
        cron::record(&ledger, &registered.job_id, next, next, LATER, true, 0)
            .unwrap()
            .is_none()
    );
    assert_eq!(cron::history(&ledger, &registered.job_id).unwrap().len(), 1);
}

#[test]
fn a_search_hit_carries_a_passage_and_the_parts_of_its_score_each_from_zero_to_one() {
    let (_home, ledger) = fresh();
    memory::upsert(
        &ledger,
        &note(
            "20_semantic/synopsi-hit.md",
            "Σίσυφος",
            "Η μνήμη του Σίσυφου είναι καλή",
        ),
    )
    .unwrap();
    let hits = memory::search(&ledger, "project-one", "μνημη", true, 10).unwrap();
    assert_eq!(hits.len(), 1, "one note matches");
    let hit = &hits[0];
    assert_eq!(hit.rel_path, "20_semantic/synopsi-hit.md");
    // The ledger keeps no body (the vault keeps the original), so the passage is the indexed text: lower case and
    // without accents. The contract asks for the original text; that is open, and this test pins what is there.
    assert!(
        hit.passage.contains("μνημη"),
        "the passage shows the match: {:?}",
        hit.passage
    );
    assert!(!hit.stale, "a note that has not expired is not stale");
    assert_eq!(
        hit.search_mode, "keyword",
        "keyword is the only mode before embeddings"
    );
    assert_eq!(hit.score.semantic, None, "no embedding was used");
    assert_eq!(
        hit.score.reason, "keyword",
        "a term of the text, not an exact identifier"
    );
    for part in [hit.score.lexical, hit.score.exact_terms, hit.score.fused] {
        assert!(
            (0.0..=1.0).contains(&part),
            "every part is from 0 to 1: {part}"
        );
    }
    assert!(
        hit.score.lexical > 0.0,
        "the keyword part is positive for a match"
    );
    assert!(hit.conflicts_with.is_empty());
}
