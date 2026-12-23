//! Notes for the tests of the memory index.
#![allow(clippy::unwrap_used, dead_code)]

use harness_ledger::Ledger;
use harness_ledger::memory::{
    self, By, Layer, MemoryHit, NoteDraft, NoteRecord, NoteStamp, Search,
};

pub const PROJECT: &str = "project-one";

/// A note at `path`, whose folder gives the layer and whose file name gives the ID.
pub fn note(path: &str, title: &str, body: &str) -> NoteDraft {
    let layers = [Layer::Working, Layer::Episodic, Layer::Procedural];
    let layer = layers
        .into_iter()
        .find(|layer| path.starts_with(layer.folder()));
    let name = path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .trim_end_matches(".md");
    let name: String = name.chars().filter(char::is_ascii_alphanumeric).collect();
    NoteDraft {
        note_id: format!("note-{name}"),
        rel_path: path.into(),
        source_sha256: super::hash_of(&format!("{title}\n{body}")),
        project_id: PROJECT.into(),
        layer: layer.unwrap_or(Layer::Semantic),
        title: title.into(),
        about: None,
        body: body.into(),
        tags: vec![],
        valid_from: "2026-12-23T10:00:00.000Z".into(),
        valid_to: None,
        expired_reason: None,
        replaces: vec![],
        derived_from: vec![],
        pinned: false,
        ai_visible: true,
        probation: false,
        origin_id: "user".into(),
        evidence: vec![],
        confidence: 0.8,
    }
}

pub fn put(ledger: &Ledger, draft: &NoteDraft) -> NoteRecord {
    memory::upsert(ledger, draft).unwrap()
}

/// Stores a note, and the owner says yes to it.
pub fn confirmed(ledger: &Ledger, draft: &NoteDraft) -> NoteRecord {
    let stored = put(ledger, draft);
    if stored.probation {
        memory::approve(ledger, &stored.note_id, &stored.content_sha256, By::Owner).unwrap()
    } else {
        stored
    }
}

pub fn stamp(draft: &NoteDraft) -> NoteStamp {
    NoteStamp {
        note_id: draft.note_id.clone(),
        source_sha256: draft.source_sha256.clone(),
    }
}

/// What a search without word forms answers.
pub fn find(ledger: &Ledger, query: &str, for_ai: bool) -> Vec<MemoryHit> {
    let words = memory::words(query);
    let asked = Search {
        project_id: PROJECT,
        query,
        words: &words,
        for_ai,
        limit: 10,
        among: None,
    };
    memory::search(ledger, &asked).unwrap()
}

/// The IDs of the hits, the best first.
pub fn ids(hits: &[MemoryHit]) -> Vec<&str> {
    hits.iter().map(|hit| hit.note_id.as_str()).collect()
}
