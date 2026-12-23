//! Reading notes in: the vault says which files it has, the index answers which of them it wants, and the vault sends those. The index
//! refuses what may never be in it, note by note, so one bad file does not keep the others out.

use super::{Layer, NoteDraft, NoteRecord, layer_text, list_text, load, settle};
use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{check_id, fitting, is_sha256_hex};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::search_text::{self, ANALYZER_VERSION};
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// One file of the vault: the ID in it and the digest of its path and bytes. The index only compares the digest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteStamp {
    pub note_id: String,
    pub source_sha256: String,
}

/// What the vault has for one project. Every part may be left out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncRequest {
    pub project_id: String,
    /// All files of the project. What is not among them leaves the index. An empty list empties it.
    pub present: Option<Vec<NoteStamp>>,
    /// Notes to read in.
    pub notes: Option<Vec<NoteDraft>>,
    /// Notes that leave without a trace: the decisions about them go too.
    pub forget: Option<Vec<String>>,
}

/// A note that the index did not take, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedNote {
    pub note_id: String,
    pub rel_path: String,
    pub code: String,
    pub message: String,
}

/// What an index sync found and did for one project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IndexSync {
    /// Notes of the project in the index after the sync.
    pub indexed: i64,
    /// Notes that left the index, and index rows that belonged to no note.
    pub removed: i64,
    /// Notes that the vault has to send: new ones, changed ones, and those that were folded by older rules.
    pub wanted: Vec<String>,
    /// Notes that were sent and not taken.
    pub refused: Vec<RefusedNote>,
    /// Every project that has notes in the index. The vault empties the ones that it has no files for any more.
    pub projects: Vec<String>,
}

/// Brings the index of one project in line with its files.
pub fn index_sync(ledger: &Ledger, request: &SyncRequest) -> Result<IndexSync> {
    let done = ledger.write(|tx| index_sync_in(ledger, tx, request))?;
    after_sync(ledger, request)?;
    Ok(done)
}

/// What a sync owes after its commit: the words of a forgotten note also leave the write-ahead file. While another program reads the
/// database they cannot, and then the note is not called forgotten. The same request once more finishes it.
pub fn after_sync(ledger: &Ledger, request: &SyncRequest) -> Result<()> {
    let forgets = request.forget.as_ref().is_some_and(|ids| !ids.is_empty());
    if forgets && !ledger.empty_write_ahead_file()? {
        return Err(LedgerError::Locked);
    }
    Ok(())
}

pub fn index_sync_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    request: &SyncRequest,
) -> Result<IndexSync> {
    let project = request.project_id.as_str();
    check_id("/project_id", project)?;
    let mut removed = 0;
    for id in request.forget.iter().flatten() {
        removed += forget(tx, project, id)?;
    }
    let mut refused = Vec::new();
    for draft in request.notes.iter().flatten() {
        let taken = if draft.project_id == project {
            guarded(tx, || put(ledger, tx, draft))
        } else {
            Err(LedgerError::ContractRule {
                path: "/notes/project_id".into(),
                message: "a sync is for the notes of one project".into(),
            })
        };
        match taken {
            Ok(()) => {}
            // These end the whole sync: they say nothing about the note.
            Err(
                error @ (LedgerError::Locked
                | LedgerError::LowDisk(_)
                | LedgerError::Corrupt(_)
                | LedgerError::Internal(_)),
            ) => {
                return Err(error);
            }
            Err(error) => refused.push(RefusedNote {
                note_id: draft.note_id.clone(),
                rel_path: draft.rel_path.clone(),
                code: error.code().to_owned(),
                message: error.to_string(),
            }),
        }
    }
    let mut wanted = Vec::new();
    if let Some(present) = &request.present {
        removed += remove_others(tx, project, present)?;
        wanted = wanted_of(tx, project, present)?;
    }
    settle::settle(tx, project, &ledger.now())?;
    let indexed = tx.query_row(
        "SELECT count(*) FROM memory_notes WHERE project_id = ?1",
        [project],
        |row| row.get(0),
    )?;
    let projects = tx
        .prepare("SELECT DISTINCT project_id FROM memory_notes ORDER BY project_id")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(IndexSync {
        indexed,
        removed,
        wanted,
        refused,
        projects,
    })
}

/// Adds or updates one note, and works out what follows for the others.
pub fn upsert(ledger: &Ledger, draft: &NoteDraft) -> Result<NoteRecord> {
    ledger.write(|tx| upsert_in(ledger, tx, draft))
}

pub fn upsert_in(ledger: &Ledger, tx: &Transaction<'_>, draft: &NoteDraft) -> Result<NoteRecord> {
    put(ledger, tx, draft)?;
    settle::settle(tx, &draft.project_id, &ledger.now())?;
    load(tx, &draft.note_id)
}

/// Runs one step that may fail without taking the steps before it along.
fn guarded(tx: &Transaction<'_>, step: impl FnOnce() -> Result<()>) -> Result<()> {
    tx.execute_batch("SAVEPOINT one_note")?;
    let done = step();
    if done.is_err() {
        tx.execute_batch("ROLLBACK TO one_note")?;
    }
    tx.execute_batch("RELEASE one_note")?;
    done
}

fn put(ledger: &Ledger, tx: &Transaction<'_>, draft: &NoteDraft) -> Result<()> {
    check(draft)?;
    let valid_from = utc_input("/valid_from", &draft.valid_from)?;
    let valid_to = draft
        .valid_to
        .as_deref()
        .map(|end| utc_input("/valid_to", end))
        .transpose()?;
    // One path holds one file. Another note that had this path is gone.
    let before: Option<String> = tx
        .prepare_cached("SELECT note_id FROM memory_notes WHERE rel_path = ?1 AND note_id <> ?2")?
        .query_map([&draft.rel_path, &draft.note_id], |row| row.get(0))?
        .next()
        .transpose()?;
    if let Some(before) = before {
        remove(tx, &before)?;
    }
    let fts_id: i64 = tx
        .prepare_cached(
            "SELECT coalesce((SELECT fts_id FROM memory_notes WHERE note_id = ?1),
                             (SELECT max(fts_id) + 1 FROM memory_notes), 1)",
        )?
        .query_row([&draft.note_id], |row| row.get(0))?;
    tx.prepare_cached("DELETE FROM memory_fts WHERE rowid = ?1")?
        .execute([fts_id])?;
    tx.prepare_cached(
        "INSERT INTO memory_notes (note_id, rel_path, project_id, layer, title, about, about_key, content_sha256, source_sha256,
             analyzer, valid_from, file_valid_to, file_reason, replaces_json, derived_json, is_held, pinned, ai_visible,
             tags_json, origin_id, evidence_json, confidence, updated_at, fts_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)
         ON CONFLICT (note_id) DO UPDATE SET rel_path = ?2, project_id = ?3, layer = ?4, title = ?5, about = ?6, about_key = ?7,
             content_sha256 = ?8, source_sha256 = ?9, analyzer = ?10, valid_from = ?11, file_valid_to = ?12, file_reason = ?13,
             replaces_json = ?14, derived_json = ?15, is_held = ?16, pinned = ?17, ai_visible = ?18, tags_json = ?19,
             origin_id = ?20, evidence_json = ?21, confidence = ?22, updated_at = ?23,
             rejected_reason = CASE WHEN content_sha256 = ?8 THEN rejected_reason END",
    )?
    .execute(params![
        draft.note_id,
        draft.rel_path,
        draft.project_id,
        layer_text(draft.layer)?,
        draft.title,
        draft.about,
        draft.about.as_deref().map(search_text::subject),
        draft.claim(&valid_from),
        draft.source_sha256,
        ANALYZER_VERSION,
        valid_from,
        valid_to,
        draft.expired_reason,
        list_text(&draft.replaces),
        list_text(&draft.derived_from),
        draft.probation,
        draft.pinned,
        draft.ai_visible,
        list_text(&draft.tags),
        draft.origin_id,
        list_text(&draft.evidence),
        draft.confidence,
        ledger.now(),
        fts_id
    ])?;
    tx.prepare_cached(
        "INSERT INTO memory_fts (note_id, project_id, layer, title, body, tags, exact_terms, body_original, rowid)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )?
    .execute(params![
        draft.note_id,
        draft.project_id,
        layer_text(draft.layer)?,
        search_text::body_text(&draft.title),
        search_text::body_text(&draft.body),
        search_text::body_text(&draft.tags.join(" ")),
        search_text::exact_terms(&format!("{} {} {}", draft.title, draft.body, draft.tags.join(" "))),
        draft.body,
        fts_id
    ])?;
    // A changed note keeps the evidence that it names now. The text of a note is in its Markdown file.
    blobs::forget(tx, "evidence", &draft.note_id)?;
    blobs::refer_in(tx, "evidence", &draft.note_id, &draft.evidence)?;
    // What a list or a search answers with. A note that does not fit is not kept.
    fitting("NoteHeader", load(tx, &draft.note_id)?)?;
    Ok(())
}

fn rule(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

fn check(draft: &NoteDraft) -> Result<()> {
    check_id("/note_id", &draft.note_id)?;
    check_path(&draft.rel_path, draft.layer)?;
    if !(0.0..=1.0).contains(&draft.confidence) {
        return Err(rule("/confidence", "confidence is from 0 to 1"));
    }
    if !is_sha256_hex(&draft.source_sha256) {
        return Err(rule("/source_sha256", "the digest of the file is expected"));
    }
    for (path, ids) in [
        ("/replaces", &draft.replaces),
        ("/derived_from", &draft.derived_from),
    ] {
        for id in ids {
            check_id(path, id)?;
        }
        if ids.contains(&draft.note_id) {
            return Err(rule(path, "a note does not name itself"));
        }
    }
    Ok(())
}

fn check_path(path: &str, layer: Layer) -> Result<()> {
    let parts: Vec<&str> = path.split('/').collect();
    let folders = &parts[..parts.len() - 1];
    // `Private/` is the same folder on the usual macOS disk. The last part is the note itself.
    let is_private = folders
        .iter()
        .any(|part| search_text::fold(part) == "private");
    if is_private || parts.iter().any(|part| matches!(*part, "" | "." | "..")) {
        return Err(rule(
            "/rel_path",
            "a note path is relative to the vault and is not private",
        ));
    }
    // The folder says the layer to a person. A fact that calls itself a working note would not wait for its confirmation.
    if folders.first() != Some(&layer.folder()) {
        return Err(rule(
            "/rel_path",
            "the note is in the folder of another layer",
        ));
    }
    Ok(())
}

/// Takes a note out of the index. Returns how many rows that were.
fn remove(tx: &Transaction<'_>, note_id: &str) -> Result<i64> {
    tx.prepare_cached(
        "DELETE FROM memory_fts WHERE rowid = (SELECT fts_id FROM memory_notes WHERE note_id = ?1)",
    )?
    .execute([note_id])?;
    blobs::forget(tx, "evidence", note_id)?;
    let count = tx
        .prepare_cached("DELETE FROM memory_notes WHERE note_id = ?1")?
        .execute([note_id])?;
    Ok(i64::try_from(count).unwrap_or(i64::MAX))
}

fn forget(tx: &Transaction<'_>, project: &str, note_id: &str) -> Result<i64> {
    let is_here: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM memory_notes WHERE note_id = ?1 AND project_id = ?2)",
        [note_id, project],
        |row| row.get(0),
    )?;
    // The claim as it is now, whoever it was confirmed for, and every earlier text of this note. A note that is here may have been
    // in another project before. One that is not here may belong to another project, which keeps its decisions.
    tx.execute(
        "DELETE FROM memory_decisions WHERE (note_id = ?2 AND (project_id = ?1 OR ?3)) OR (project_id = ?1
           AND content_sha256 = (SELECT content_sha256 FROM memory_notes WHERE note_id = ?2 AND project_id = ?1))",
        params![project, note_id, is_here],
    )?;
    // The answers that are kept for repeated commands hold titles, paths and reasons.
    tx.execute(
        "DELETE FROM commands WHERE method >= 'memory.' AND method < 'memory/' AND status = 'done'
           AND instr(answer_json, ?1) > 0",
        [note_id],
    )?;
    if is_here { remove(tx, note_id) } else { Ok(0) }
}

/// Removes the notes of the project that have no file any more, and index rows that belong to no note.
fn remove_others(tx: &Transaction<'_>, project: &str, present: &[NoteStamp]) -> Result<i64> {
    let kept: HashSet<&str> = present.iter().map(|stamp| stamp.note_id.as_str()).collect();
    let mut removed = 0;
    for id in ids(
        tx,
        "SELECT note_id FROM memory_notes WHERE project_id = ?1",
        project,
    )? {
        if !kept.contains(id.as_str()) {
            removed += remove(tx, &id)?;
        }
    }
    let strays = tx.execute(
        "DELETE FROM memory_fts WHERE project_id = ?1
           AND rowid NOT IN (SELECT fts_id FROM memory_notes WHERE project_id = ?1)",
        [project],
    )?;
    Ok(removed + i64::try_from(strays).unwrap_or(i64::MAX))
}

fn wanted_of(tx: &Transaction<'_>, project: &str, present: &[NoteStamp]) -> Result<Vec<String>> {
    let mut statement = tx.prepare(
        "SELECT note_id, source_sha256 FROM memory_notes WHERE project_id = ?1 AND analyzer = ?2
           AND fts_id IN (SELECT rowid FROM memory_fts WHERE project_id = ?1)",
    )?;
    let known: HashSet<(String, String)> = statement
        .query_map([project, ANALYZER_VERSION], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(present
        .iter()
        .filter(|stamp| !known.contains(&(stamp.note_id.clone(), stamp.source_sha256.clone())))
        .map(|stamp| stamp.note_id.clone())
        .collect())
}

fn ids(tx: &Transaction<'_>, sql: &str, project: &str) -> Result<Vec<String>> {
    let mut statement = tx.prepare(sql)?;
    let ids = statement
        .query_map([project], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}
