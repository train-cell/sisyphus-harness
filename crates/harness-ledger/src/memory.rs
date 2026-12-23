//! Memory notes: the index of the Markdown vault. Visibility is applied before anything is indexed or
//! returned: private paths are refused, probationary and expired notes are excluded from AI retrieval, and
//! the search text is derived by the same steps on ingestion and query (plan §9.1, Appendix H7).

use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, check_contract, enum_of, parse_stored, text_of, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::migrate::sha256_hex;
use crate::search_text;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The four memory layers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    /// Working notes, with a soft time limit.
    Working,
    /// Dated handoffs.
    Episodic,
    /// Confirmed facts; proposals stay out of retrieval until confirmed.
    Semantic,
    /// Confirmed procedures.
    Procedural,
}

/// A note to write. The body is indexed and hashed; the vault keeps the original.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteDraft {
    /// The path, relative to the vault.
    pub rel_path: String,
    /// The project.
    pub project_id: String,
    /// The layer.
    pub layer: Layer,
    /// The title.
    pub title: String,
    /// The body text, as written.
    pub body: String,
    /// The tags.
    pub tags: Vec<String>,
    /// When the note becomes valid, in UTC.
    pub valid_from: String,
    /// Pinned notes are kept by the curator.
    pub pinned: bool,
    /// `false` for `ai: false` and `#noai` notes.
    pub ai_visible: bool,
    /// Proposals that wait for confirmation.
    pub probation: bool,
    /// Where the note came from (an origin ID, as the telemetry contract names it).
    pub origin_id: String,
    /// The evidence handles that support the note, as the run contract shapes them.
    pub evidence: Vec<Value>,
    /// Confidence from the evidence, from 0 to 1.
    pub confidence: f64,
}

/// One note row.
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
    /// The digest of the body.
    pub content_sha256: String,
    /// When it became valid.
    pub valid_from: String,
    /// When it stopped being valid, if it did.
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

/// One hit of a search: a passage of a note, with the parts of its score (contract `MemoryHit`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryHit {
    pub note_id: String,
    pub rel_path: String,
    pub project_id: String,
    pub passage: String,
    pub valid_from: String,
    pub stale: bool,
    pub search_mode: String,
    pub score: ScoreParts,
    pub conflicts_with: Vec<String>,
}

/// The parts of a score, each from 0 to 1. Keyword search has no embedding, so `semantic` is absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScoreParts {
    pub lexical: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub semantic: Option<f64>,
    pub exact_terms: f64,
    pub fused: f64,
    pub reason: String,
}

/// Adds or updates a note by its path. Private paths are refused before anything is stored.
pub fn upsert(ledger: &Ledger, draft: &NoteDraft) -> Result<NoteRecord> {
    check_path(&draft.rel_path)?;
    if !(0.0..=1.0).contains(&draft.confidence) {
        return Err(LedgerError::ContractRule {
            path: "/confidence".into(),
            message: "confidence is from 0 to 1".into(),
        });
    }
    let valid_from = utc_input("/valid_from", &draft.valid_from)?;
    let now = ledger.now();
    let content = sha256_hex(&draft.body);
    let fresh_id = ledger.new_id("note");
    ledger.write(|tx| {
        let existing: Option<String> = tx
            .query_row(
                "SELECT note_id FROM memory_notes WHERE rel_path = ?1",
                [&draft.rel_path],
                |row| row.get(0),
            )
            .optional()?;
        let note_id = match existing {
            Some(id) => {
                tx.execute(
                    "UPDATE memory_notes SET project_id = ?2, layer = ?3, title = ?4, content_sha256 = ?5,
                         valid_from = ?6, pinned = ?7, ai_visible = ?8, probation = ?9, tags_json = ?10,
                         origin_id = ?11, evidence_json = ?12, confidence = ?13, updated_at = ?14
                     WHERE note_id = ?1",
                    params![
                        id,
                        draft.project_id,
                        text_of(&draft.layer)?,
                        draft.title,
                        content,
                        valid_from,
                        i64::from(draft.pinned),
                        i64::from(draft.ai_visible),
                        i64::from(draft.probation),
                        canonical(&serde_json::json!(draft.tags)),
                        draft.origin_id,
                        canonical(&serde_json::json!(draft.evidence)),
                        draft.confidence,
                        now
                    ],
                )?;
                tx.execute("DELETE FROM memory_fts WHERE note_id = ?1", [&id])?;
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO memory_notes (note_id, rel_path, project_id, layer, title, content_sha256, valid_from,
                         pinned, ai_visible, probation, tags_json, origin_id, evidence_json, confidence, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                    params![
                        fresh_id,
                        draft.rel_path,
                        draft.project_id,
                        text_of(&draft.layer)?,
                        draft.title,
                        content,
                        valid_from,
                        i64::from(draft.pinned),
                        i64::from(draft.ai_visible),
                        i64::from(draft.probation),
                        canonical(&serde_json::json!(draft.tags)),
                        draft.origin_id,
                        canonical(&serde_json::json!(draft.evidence)),
                        draft.confidence,
                        now
                    ],
                )?;
                fresh_id.clone()
            }
        };
        insert_fts(tx, &note_id, draft)?;
        // A changed note keeps the evidence that it names now. The text of a note is in its Markdown file.
        blobs::forget(tx, "evidence", &note_id)?;
        blobs::refer_in(tx, "evidence", &note_id, &draft.evidence)?;
        // What a list or a search answers with. A note that does not fit is not kept: the transaction ends here.
        let note = load(tx, &note_id)?;
        check_contract("NoteHeader", &to_json(&note)?)?;
        Ok(note)
    })
}

/// Searches the notes of one project. With `for_ai`, probationary, hidden and expired notes are left out.
/// Exact accented matches rank first.
pub fn search(
    ledger: &Ledger,
    project_id: &str,
    query: &str,
    for_ai: bool,
    limit: u32,
) -> Result<Vec<MemoryHit>> {
    let expression = search_text::query_expression(query)?;
    let exact = search_text::exact_query(query);
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT n.note_id, n.rel_path, n.project_id, n.valid_from, n.title,
                    f.body_original, bm25(memory_fts),
                    instr(lower(f.exact_terms), ?4) > 0, n.valid_to IS NOT NULL
             FROM memory_fts f JOIN memory_notes n ON n.note_id = f.note_id
             WHERE memory_fts MATCH ?1 AND n.project_id = ?2
               AND (?3 = 0 OR (n.probation = 0 AND n.ai_visible = 1 AND n.valid_to IS NULL))
             ORDER BY instr(lower(f.exact_terms), ?4) > 0 DESC, bm25(memory_fts)
             LIMIT ?5",
        )?;
        let rows = statement
            .query_map(
                params![
                    expression,
                    project_id,
                    i64::from(for_ai),
                    exact,
                    i64::from(limit)
                ],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, f64>(6)?,
                        row.get::<_, bool>(7)?,
                        row.get::<_, bool>(8)?,
                    ))
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .map(
                |(
                    note_id,
                    rel_path,
                    project_id,
                    valid_from,
                    title,
                    body,
                    bm25,
                    exact_hit,
                    stale,
                )| {
                    // FTS5 `bm25` is negative for a match, and more negative is better. The lexical part maps the
                    // magnitude into 0 to 1; an exact term adds half, so that exact matches rank first.
                    let magnitude = (-bm25).max(0.0);
                    let lexical = magnitude / (1.0 + magnitude);
                    let exact_terms = if exact_hit { 1.0 } else { 0.0 };
                    // The search matched the folded text; the passage is cut from the body as it was written.
                    let passage = search_text::passage(&body, query);
                    MemoryHit {
                        note_id,
                        rel_path,
                        project_id,
                        passage: if passage.is_empty() { title } else { passage },
                        valid_from,
                        stale,
                        search_mode: "keyword".into(),
                        score: ScoreParts {
                            lexical,
                            semantic: None,
                            exact_terms,
                            fused: (lexical + 0.5 * exact_terms).min(1.0),
                            reason: if exact_hit { "exact_term" } else { "keyword" }.into(),
                        },
                        conflicts_with: Vec::new(),
                    }
                },
            )
            .collect())
    })
}

/// Confirms a probationary note, so that retrieval can use it.
pub fn approve(ledger: &Ledger, note_id: &str) -> Result<NoteRecord> {
    ledger.write(|tx| {
        let current = load(tx, note_id)?;
        if !current.probation {
            return Err(LedgerError::InvalidTransition {
                from: "confirmed".into(),
                to: "confirmed".into(),
            });
        }
        tx.execute(
            "UPDATE memory_notes SET probation = 0 WHERE note_id = ?1",
            [note_id],
        )?;
        load(tx, note_id)
    })
}

/// Rejects a note: it stops being valid, with the reason. It stays in the index for inspection, but search
/// leaves it out.
pub fn reject(ledger: &Ledger, note_id: &str, reason: &str) -> Result<NoteRecord> {
    let now = ledger.now();
    ledger.write(|tx| {
        let current = load(tx, note_id)?;
        if current.valid_to.is_some() {
            return Err(LedgerError::InvalidTransition {
                from: "expired".into(),
                to: "expired".into(),
            });
        }
        tx.execute(
            "UPDATE memory_notes SET valid_to = ?2, expired_reason = ?3, probation = 0 WHERE note_id = ?1",
            params![note_id, now, reason],
        )?;
        load(tx, note_id)
    })
}

/// Reads one note.
pub fn get(ledger: &Ledger, note_id: &str) -> Result<NoteRecord> {
    ledger.read(|connection| load_on(connection, note_id))
}

fn check_path(path: &str) -> Result<()> {
    // `Private/` is the same folder on the usual macOS disk. The last part is the note itself.
    let folders = path.split('/').rev().skip(1);
    let private = folders
        .into_iter()
        .any(|part| part.eq_ignore_ascii_case("private"));
    let escapes = path.starts_with('/') || path.split('/').any(|part| part == "..");
    if private || escapes || path.is_empty() {
        return Err(LedgerError::ContractRule {
            path: "/rel_path".into(),
            message: "a note path is relative to the vault and is not private".into(),
        });
    }
    Ok(())
}

fn insert_fts(tx: &Transaction<'_>, note_id: &str, draft: &NoteDraft) -> Result<()> {
    tx.execute(
        "INSERT INTO memory_fts (note_id, project_id, layer, title, body, tags, exact_terms, body_original)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            note_id,
            draft.project_id,
            text_of(&draft.layer)?,
            search_text::body_text(&draft.title),
            search_text::body_text(&draft.body),
            search_text::body_text(&draft.tags.join(" ")),
            search_text::exact_terms(&format!("{} {}", draft.title, draft.body)),
            draft.body
        ],
    )?;
    Ok(())
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<NoteRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<NoteRecord> {
    let row = connection
        .query_row(
            "SELECT note_id, rel_path, project_id, layer, title, content_sha256, valid_from, valid_to, expired_reason,
                    pinned, ai_visible, probation, tags_json, origin_id, evidence_json, confidence, replaced_by, updated_at
             FROM memory_notes WHERE note_id = ?1",
            [id],
            |row| {
                Ok(NoteRow {
                    note_id: row.get(0)?,
                    rel_path: row.get(1)?,
                    project_id: row.get(2)?,
                    layer: row.get(3)?,
                    title: row.get(4)?,
                    content_sha256: row.get(5)?,
                    valid_from: row.get(6)?,
                    valid_to: row.get(7)?,
                    expired_reason: row.get(8)?,
                    pinned: row.get(9)?,
                    ai_visible: row.get(10)?,
                    probation: row.get(11)?,
                    tags: row.get(12)?,
                    origin_id: row.get(13)?,
                    evidence: row.get(14)?,
                    confidence: row.get(15)?,
                    replaced_by: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("note {id}")))?;
    Ok(NoteRecord {
        note_id: row.note_id,
        rel_path: row.rel_path,
        project_id: row.project_id,
        layer: enum_of(&row.layer)?,
        title: row.title,
        content_sha256: row.content_sha256,
        valid_from: row.valid_from,
        valid_to: row.valid_to,
        expired_reason: row.expired_reason,
        pinned: row.pinned == 1,
        ai_visible: row.ai_visible == 1,
        probation: row.probation == 1,
        tags: serde_json::from_value(parse_stored(&row.tags)?)
            .map_err(|e| LedgerError::Corrupt(e.to_string()))?,
        origin_id: row.origin_id,
        evidence: serde_json::from_value(parse_stored(&row.evidence)?)
            .map_err(|e| LedgerError::Corrupt(e.to_string()))?,
        confidence: row.confidence,
        replaced_by: row.replaced_by,
        updated_at: row.updated_at,
    })
}

/// The stored columns of one note, as the query reads them. The JSON columns are parsed after the read.
struct NoteRow {
    note_id: String,
    rel_path: String,
    project_id: String,
    layer: String,
    title: String,
    content_sha256: String,
    valid_from: String,
    valid_to: Option<String>,
    expired_reason: Option<String>,
    pinned: i64,
    ai_visible: i64,
    probation: i64,
    tags: String,
    origin_id: String,
    evidence: String,
    confidence: f64,
    replaced_by: Option<String>,
    updated_at: String,
}

/// What an index sync found and did for one project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IndexSync {
    /// Index rows of the project after the sync.
    pub indexed: i64,
    /// Index rows removed: rows of deleted notes, and second rows of one note.
    pub removed: i64,
    /// Notes of the project with no index row. The ledger keeps no note bodies, so the vault adds these again.
    pub unindexed: Vec<String>,
}

/// Brings the search index of one project in line with its notes. Rows whose note is gone and duplicate rows
/// are removed. Notes with no row are reported, not rebuilt: the body is kept only in the index.
pub fn index_sync(ledger: &Ledger, project_id: &str) -> Result<IndexSync> {
    ledger.write(|tx| index_sync_in(tx, project_id))
}

pub fn index_sync_in(tx: &Transaction<'_>, project_id: &str) -> Result<IndexSync> {
    let orphans = tx.execute(
        "DELETE FROM memory_fts WHERE project_id = ?1
           AND note_id NOT IN (SELECT note_id FROM memory_notes)",
        [project_id],
    )?;
    let duplicates = tx.execute(
        "DELETE FROM memory_fts WHERE project_id = ?1
           AND rowid NOT IN (SELECT MIN(rowid) FROM memory_fts WHERE project_id = ?1 GROUP BY note_id)",
        [project_id],
    )?;
    let indexed: i64 = tx.query_row(
        "SELECT COUNT(*) FROM memory_fts WHERE project_id = ?1",
        [project_id],
        |row| row.get(0),
    )?;
    let mut statement = tx.prepare(
        "SELECT note_id FROM memory_notes WHERE project_id = ?1
           AND note_id NOT IN (SELECT note_id FROM memory_fts WHERE project_id = ?1)
         ORDER BY note_id",
    )?;
    let unindexed = statement
        .query_map([project_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(IndexSync {
        indexed,
        removed: i64::try_from(orphans + duplicates).unwrap_or(i64::MAX),
        unindexed,
    })
}
