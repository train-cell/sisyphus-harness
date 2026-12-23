//! Memory notes: the index of the Markdown vault. Visibility is applied before anything is indexed or
//! returned: private paths are refused, probationary and expired notes are excluded from AI retrieval, and
//! the search text is derived by the same steps on ingestion and query (plan §9.1, Appendix H7).

use crate::codec::{canonical, enum_of, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::migrate::sha256_hex;
use crate::search_text;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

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
}

/// Adds or updates a note by its path. Private paths are refused before anything is stored.
pub fn upsert(ledger: &Ledger, draft: &NoteDraft) -> Result<NoteRecord> {
    check_path(&draft.rel_path)?;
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
                         updated_at = ?11
                     WHERE note_id = ?1",
                    params![
                        id,
                        draft.project_id,
                        text_of(&draft.layer)?,
                        draft.title,
                        content,
                        draft.valid_from,
                        i64::from(draft.pinned),
                        i64::from(draft.ai_visible),
                        i64::from(draft.probation),
                        canonical(&serde_json::json!(draft.tags)),
                        now
                    ],
                )?;
                tx.execute("DELETE FROM memory_fts WHERE note_id = ?1", [&id])?;
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO memory_notes (note_id, rel_path, project_id, layer, title, content_sha256, valid_from,
                         pinned, ai_visible, probation, tags_json, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        fresh_id,
                        draft.rel_path,
                        draft.project_id,
                        text_of(&draft.layer)?,
                        draft.title,
                        content,
                        draft.valid_from,
                        i64::from(draft.pinned),
                        i64::from(draft.ai_visible),
                        i64::from(draft.probation),
                        canonical(&serde_json::json!(draft.tags)),
                        now
                    ],
                )?;
                fresh_id.clone()
            }
        };
        insert_fts(tx, &note_id, draft)?;
        load(tx, &note_id)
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
) -> Result<Vec<NoteRecord>> {
    let expression = search_text::query_expression(query)?;
    let exact = search_text::exact_query(query);
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT n.note_id FROM memory_fts f JOIN memory_notes n ON n.note_id = f.note_id
             WHERE memory_fts MATCH ?1 AND n.project_id = ?2
               AND (?3 = 0 OR (n.probation = 0 AND n.ai_visible = 1 AND n.valid_to IS NULL))
             ORDER BY instr(lower(f.exact_terms), ?4) > 0 DESC, bm25(memory_fts)
             LIMIT ?5",
        )?;
        let ids: Vec<String> = statement
            .query_map(
                params![
                    expression,
                    project_id,
                    i64::from(for_ai),
                    exact,
                    i64::from(limit)
                ],
                |row| row.get(0),
            )?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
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
    let private = path.starts_with("private/") || path.contains("/private/");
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
        "INSERT INTO memory_fts (note_id, project_id, layer, title, body, tags, exact_terms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            note_id,
            draft.project_id,
            text_of(&draft.layer)?,
            search_text::body_text(&draft.title),
            search_text::body_text(&draft.body),
            search_text::body_text(&draft.tags.join(" ")),
            search_text::exact_terms(&format!("{} {}", draft.title, draft.body))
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
                    pinned, ai_visible, probation, tags_json
             FROM memory_notes WHERE note_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, i64>(10)?,
                    row.get::<_, i64>(11)?,
                    row.get::<_, String>(12)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("note {id}")))?;
    Ok(NoteRecord {
        note_id: row.0,
        rel_path: row.1,
        project_id: row.2,
        layer: enum_of(&row.3)?,
        title: row.4,
        content_sha256: row.5,
        valid_from: row.6,
        valid_to: row.7,
        expired_reason: row.8,
        pinned: row.9 == 1,
        ai_visible: row.10 == 1,
        probation: row.11 == 1,
        tags: serde_json::from_value(parse_stored(&row.12)?)
            .map_err(|e| LedgerError::Corrupt(e.to_string()))?,
    })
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
    ledger.write(|tx| {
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
    })
}
