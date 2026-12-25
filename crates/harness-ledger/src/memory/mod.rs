//! The index of the memory vault (plan §9.1, Appendix H7). The Markdown files are the notes; what is here is made from them.
//!
//! The index decides what a search may show, so that no caller has to: a fact or a procedure waits until it is confirmed, a
//! corrected claim ends together with everything that was made from it, and private paths never come in. A decision about a
//! note is kept apart from the index and names the claim by its digest, so it outlives a rebuild and never covers another text.

mod decide;
mod graph;
mod index;
mod search;
mod settle;

pub use crate::question::{ScoreParts, Word, words};
pub use decide::{By, approve, approve_in, reject, reject_in, still_in_force};
pub use graph::{EdgeKind, GraphEdge, GraphNode, MOST_NODES, NoteGraph, graph};
pub use index::{
    IndexSync, NoteStamp, RefusedNote, SyncRequest, after_sync, index_sync, index_sync_in, upsert,
    upsert_in,
};
pub use search::{MemoryHit, Search, search, search_shown};

use crate::codec::{canonical, digest, enum_of, from_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The four memory layers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    /// Working notes, with a soft time limit.
    Working,
    /// Dated handoffs.
    Episodic,
    /// Facts.
    Semantic,
    /// How to do things.
    Procedural,
}

impl Layer {
    /// The folder of the vault that holds the notes of this layer.
    #[must_use]
    pub const fn folder(self) -> &'static str {
        match self {
            Self::Working => "00_working",
            Self::Episodic => "10_episodic",
            Self::Semantic => "20_semantic",
            Self::Procedural => "30_procedural",
        }
    }

    /// A fact or a procedure changes what the harness believes and does, so it waits for a confirmation.
    #[must_use]
    pub const fn needs_confirmation(self) -> bool {
        matches!(self, Self::Semantic | Self::Procedural)
    }
}

/// A note as the vault read it from its file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteDraft {
    /// The ID that the file names. It stays when the file moves.
    pub note_id: String,
    /// The path, relative to the vault.
    pub rel_path: String,
    /// The digest of the file and of its path, because a note that moved has other rules.
    pub source_sha256: String,
    /// The project.
    pub project_id: String,
    /// The layer. Its folder is the first part of the path.
    pub layer: Layer,
    /// The title.
    pub title: String,
    /// What the note answers. Two valid notes with one subject and other text are in conflict.
    pub about: Option<String>,
    /// The body text, as written.
    pub body: String,
    /// The tags.
    pub tags: Vec<String>,
    /// When the note becomes valid, in UTC.
    pub valid_from: String,
    /// When it ends, when the file says so.
    pub valid_to: Option<String>,
    /// Why it ends.
    pub expired_reason: Option<String>,
    /// The notes that this one corrects.
    pub replaces: Vec<String>,
    /// The notes that this one was made from.
    pub derived_from: Vec<String>,
    /// Pinned notes are kept by the curator.
    pub pinned: bool,
    /// `false` for `ai: false` and `#noai` notes.
    pub ai_visible: bool,
    /// The file asks to wait for a person, whatever the layer. That a fact waits is not the choice of its file.
    pub probation: bool,
    /// Where the note came from (an origin ID, as the telemetry contract names it).
    pub origin_id: String,
    /// The evidence handles that support the note, as the run contract shapes them.
    pub evidence: Vec<Value>,
    /// Confidence from the evidence, from 0 to 1.
    pub confidence: f64,
}

impl NoteDraft {
    /// The digest of everything that a confirmation covers. Whoever changes one of these makes another claim.
    fn claim(&self, valid_from: &str) -> String {
        digest(&json!({
            "format": "memory_claim/1",
            "project_id": self.project_id,
            "layer": self.layer,
            "title": self.title,
            "about": self.about,
            "tags": self.tags,
            "body": self.body,
            "valid_from": valid_from,
            "replaces": self.replaces,
        }))
    }
}

/// One note row, which is the contract `NoteHeader`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteRecord {
    /// The note.
    pub note_id: String,
    /// The path.
    pub rel_path: String,
    /// The project.
    pub project_id: String,
    /// The layer.
    pub layer: Layer,
    /// The title.
    pub title: String,
    /// What the note answers.
    pub about: Option<String>,
    /// The digest of the claim: everything that a confirmation covers.
    pub content_sha256: String,
    /// When it became valid.
    pub valid_from: String,
    /// When it stopped being valid, or will.
    pub valid_to: Option<String>,
    /// Why it stopped.
    pub expired_reason: Option<String>,
    /// Pinned.
    pub pinned: bool,
    /// Visible to the AI.
    pub ai_visible: bool,
    /// Waiting for confirmation.
    pub probation: bool,
    /// The tags.
    pub tags: Vec<String>,
    /// Where the note came from.
    pub origin_id: String,
    /// The evidence handles that support the note.
    pub evidence: Vec<Value>,
    /// Confidence from the evidence, from 0 to 1.
    pub confidence: f64,
    /// The note that replaced this one, when there is one.
    pub replaced_by: Option<String>,
    /// When the row last changed, in UTC.
    pub updated_at: String,
}

/// Reads one note.
pub fn get(ledger: &Ledger, note_id: &str) -> Result<NoteRecord> {
    ledger.read(|connection| load(connection, note_id))
}

/// Refuses a note of another project, in the words for a note that never was.
pub fn check_project(connection: &Connection, note_id: &str, project_id: &str) -> Result<()> {
    if load(connection, note_id)?.project_id == project_id {
        Ok(())
    } else {
        Err(unknown(note_id))
    }
}

fn unknown(note_id: &str) -> LedgerError {
    LedgerError::NotFound(format!("note {note_id}"))
}

/// The columns of a note as the queries read them. The JSON columns are parsed after the read.
struct NoteRow {
    record: NoteRecord,
    layer: String,
    tags: String,
    evidence: String,
}

fn row_of(row: &Row<'_>) -> rusqlite::Result<NoteRow> {
    Ok(NoteRow {
        layer: row.get("layer")?,
        tags: row.get("tags_json")?,
        evidence: row.get("evidence_json")?,
        record: NoteRecord {
            note_id: row.get("note_id")?,
            rel_path: row.get("rel_path")?,
            project_id: row.get("project_id")?,
            layer: Layer::Working,
            title: row.get("title")?,
            about: row.get("about")?,
            content_sha256: row.get("content_sha256")?,
            valid_from: row.get("valid_from")?,
            valid_to: row.get("valid_to")?,
            expired_reason: row.get("expired_reason")?,
            pinned: row.get("pinned")?,
            ai_visible: row.get("ai_visible")?,
            probation: row.get("probation")?,
            tags: Vec::new(),
            origin_id: row.get("origin_id")?,
            evidence: Vec::new(),
            confidence: row.get("confidence")?,
            replaced_by: row.get("replaced_by")?,
            updated_at: row.get("updated_at")?,
        },
    })
}

fn load(connection: &Connection, id: &str) -> Result<NoteRecord> {
    let row = connection
        .query_row(
            "SELECT * FROM memory_notes WHERE note_id = ?1",
            [id],
            row_of,
        )
        .optional()?
        .ok_or_else(|| unknown(id))?;
    Ok(NoteRecord {
        layer: enum_of(&row.layer)?,
        tags: from_stored(&row.tags)?,
        evidence: from_stored(&row.evidence)?,
        ..row.record
    })
}

/// A list, as a column keeps it.
fn list_text<T: Serialize>(items: &[T]) -> String {
    canonical(&json!(items))
}

fn layer_text(layer: Layer) -> Result<String> {
    text_of(&layer)
}
