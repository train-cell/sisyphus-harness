//! The passage of a search hit is the original text of the note (contract `MemoryHit.passage`): its capitals, accents
//! and final sigma are the ones the note was written with. Search itself runs on the folded text, so a query without
//! accents still finds an accented note, and the passage shows the accents.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::memory::{self, Layer, NoteDraft};

fn note(path: &str, title: &str, body: &str) -> NoteDraft {
    NoteDraft {
        rel_path: path.into(),
        project_id: "project-one".into(),
        layer: Layer::Semantic,
        title: title.into(),
        body: body.into(),
        tags: vec![],
        valid_from: "2026-12-23T18:00:00.000Z".into(),
        pinned: false,
        ai_visible: true,
        probation: false,
        origin_id: "user".into(),
        evidence: vec![],
        confidence: 0.8,
    }
}

/// Indexes one note with a title that no query below matches, then returns the passage of its only hit.
fn passage_of(query: &str, body: &str) -> String {
    let (_home, ledger) = fresh();
    memory::upsert(&ledger, &note("20_semantic/passage.md", "Τίτλος", body)).unwrap();
    let hits = memory::search(&ledger, "project-one", query, true, 10).unwrap();
    assert_eq!(hits.len(), 1, "one note matches {query:?}");
    hits[0].passage.clone()
}

#[test]
fn a_greek_passage_is_the_original_with_its_capitals_accents_and_final_sigma() {
    let body = "Η Αθήνα είναι η πρωτεύουσα της Ελλάδας. Ο Καλός Λόγος μένει.";
    // The query has no accents, and the note has them: the hit is found, and the passage is the note as written.
    assert_eq!(passage_of("αθηνα", body), body);
    assert_eq!(passage_of("καλοσ", body), body, "final sigma is kept");
    assert_eq!(
        passage_of("μενει", body),
        body,
        "a verb with an accent is found"
    );
}

#[test]
fn an_english_passage_keeps_the_case_and_the_code_words_of_the_original() {
    let body = "The Quick Brown Fox jumps over the lazy dog. parseRequest reads HTTP_Headers.";
    assert_eq!(passage_of("quick", body), body);
    // A part of a code word finds it, and the passage shows the whole word as it was written.
    assert!(passage_of("request", body).contains("parseRequest"));
    assert!(passage_of("headers", body).contains("HTTP_Headers"));
}

#[test]
fn a_mixed_passage_keeps_the_original_of_each_script_and_the_path_whole() {
    let body = "Διόρθωσε το src/main_loop.rs στο Σίσυφος για Rust users.";
    assert_eq!(passage_of("διορθωσε", body), body);
    let passage = passage_of("σισυφοσ", body);
    assert!(
        passage.contains("Σίσυφος"),
        "the Greek name as written: {passage:?}"
    );
    assert!(
        passage.contains("src/main_loop.rs"),
        "the path as written: {passage:?}"
    );
    assert!(passage_of("rust", body).contains("Rust users"));
}

#[test]
fn a_long_passage_is_cut_around_the_match_and_both_cut_ends_are_marked() {
    let before = "alpha beta gamma delta ".repeat(10);
    let after = " omega sigma kappa lambda".repeat(10);
    let body = format!("{before}Η Αθήνα είναι εδώ{after}");
    let passage = passage_of("αθηνα", &body);
    assert!(
        passage.starts_with('…') && passage.ends_with('…'),
        "both ends are cut: {passage:?}"
    );
    let core = passage.trim_start_matches('…').trim_end_matches('…');
    assert!(
        body.contains(core),
        "the passage is a piece of the original: {core:?}"
    );
    assert!(
        core.contains("Η Αθήνα"),
        "the match is in the passage, as written: {core:?}"
    );
    assert!(
        core.split_whitespace().count() <= 24,
        "a passage is at most 24 words: {core:?}"
    );
}

#[test]
fn a_note_matched_by_its_title_shows_the_start_of_its_body() {
    let body = "Πρώτη πρόταση. Δεύτερη πρόταση.";
    let (_home, ledger) = fresh();
    memory::upsert(
        &ledger,
        &note("20_semantic/title-only.md", "Σημείωση", body),
    )
    .unwrap();
    let hits = memory::search(&ledger, "project-one", "σημειωση", true, 10).unwrap();
    assert_eq!(hits.len(), 1, "the title matches");
    assert_eq!(
        hits[0].passage, body,
        "no word of the body matches, so the body is shown from its start"
    );
}
