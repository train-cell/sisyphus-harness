//! The two decisions about a note that waits: yes and no. A person decides, or two independent sessions of the person in which the
//! same claim came up (plan §9.1). A decision names the claim that was looked at, so a text that changed meanwhile is refused. No
//! decision is ever changed: a later one is added and counts.

use super::{NoteRecord, load, settle};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::BTreeSet;

/// Sessions that must have seen a claim before it counts without a person.
const ENOUGH_SESSIONS: usize = 2;
/// The steps up from a fork to its first session, at most.
const MAX_FORKS: usize = 1000;

/// Who decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By<'a> {
    /// The person who owns this installation. A person may also change an earlier decision.
    Owner,
    /// The harness itself. It may turn a claim down that waits, and it never confirms one.
    System,
    /// The sessions in which the claim came up. The ledger checks that they are independent.
    Sessions(&'a [String]),
}

/// Confirms a note, so that a search for the AI can show it.
pub fn approve(
    ledger: &Ledger,
    note_id: &str,
    content_sha256: &str,
    by: By<'_>,
) -> Result<NoteRecord> {
    ledger.write(|tx| approve_in(ledger, tx, note_id, content_sha256, by))
}

pub fn approve_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    note_id: &str,
    content_sha256: &str,
    by: By<'_>,
) -> Result<NoteRecord> {
    let note = open(tx, note_id, content_sha256, Decision::Confirmed, by)?;
    match by {
        By::Owner => {}
        By::System => return Err(refuse("a person confirms, or two independent sessions")),
        By::Sessions(sessions) => {
            check_sessions(tx, &note, sessions)?;
            check_no_contradiction(ledger, tx, &note)?;
        }
    }
    decide(ledger, tx, &note, Decision::Confirmed, by)?;
    load(tx, note_id)
}

/// The claims that a confirmed note does not end although it comes after them: they still hold when it begins. A claim with a yes
/// ends only through a note that has a yes and names it. So when nobody confirmed what corrected it, a correction of that correction
/// leaves it in force, and whoever decides must learn of it.
pub fn still_in_force(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    note: &NoteRecord,
) -> Result<Vec<String>> {
    let from = ledger.now().max(note.valid_from.clone());
    let mut statement = tx.prepare_cached(
        "WITH RECURSIVE earlier (note_id) AS (
           SELECT r.value FROM memory_notes n, json_each(n.replaces_json) r WHERE n.note_id = ?1
           UNION
           SELECT r.value FROM earlier e JOIN memory_notes n ON n.note_id = e.note_id AND n.project_id = ?2,
                               json_each(n.replaces_json) r)
         SELECT n.note_id FROM earlier e JOIN memory_notes n ON n.note_id = e.note_id
         WHERE n.project_id = ?2 AND n.note_id <> ?1 AND NOT n.probation AND (n.valid_to IS NULL OR n.valid_to > ?3)
         ORDER BY n.note_id",
    )?;
    let found = statement.query_map([&note.note_id, &note.project_id, &from], |row| row.get(0))?;
    Ok(found.collect::<std::result::Result<_, _>>()?)
}

/// Rejects a note: it ends, with the reason. It stays in the index for a person to see.
pub fn reject(
    ledger: &Ledger,
    note_id: &str,
    content_sha256: &str,
    reason: &str,
    by: By<'_>,
) -> Result<NoteRecord> {
    ledger.write(|tx| reject_in(ledger, tx, note_id, content_sha256, reason, by))
}

pub fn reject_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    note_id: &str,
    content_sha256: &str,
    reason: &str,
    by: By<'_>,
) -> Result<NoteRecord> {
    let note = open(tx, note_id, content_sha256, Decision::Rejected, by)?;
    // The reason is not part of the decision, which outlives the note. A note that is forgotten takes its words with it.
    tx.execute(
        "UPDATE memory_notes SET rejected_reason = ?2 WHERE note_id = ?1",
        [note_id, reason],
    )?;
    decide(ledger, tx, &note, Decision::Rejected, by)?;
    crate::codec::fitting("NoteHeader", load(tx, note_id)?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Decision {
    Confirmed,
    Rejected,
}

impl Decision {
    const fn text(self) -> &'static str {
        match self {
            Self::Confirmed => "confirmed",
            Self::Rejected => "rejected",
        }
    }
}

/// The note, when this decision is still open for whoever decides: while it waits for everybody, and later for a person who
/// thinks otherwise now.
fn open(
    tx: &Transaction<'_>,
    note_id: &str,
    content_sha256: &str,
    to: Decision,
    by: By<'_>,
) -> Result<NoteRecord> {
    let note = load(tx, note_id)?;
    if note.content_sha256 != content_sha256 {
        return Err(LedgerError::StaleBase);
    }
    let before: Option<String> = tx
        .query_row(
            "SELECT decision FROM memory_decisions WHERE project_id = ?1 AND content_sha256 = ?2
             ORDER BY decision_id DESC LIMIT 1",
            [&note.project_id, &note.content_sha256],
            |row| row.get(0),
        )
        .optional()?;
    let from = match before.as_deref() {
        Some(before) => before,
        None if note.probation => "waiting",
        // A note of the day is in force without a yes. Nobody has to confirm it, and a person may turn it down.
        None => Decision::Confirmed.text(),
    };
    if from != to.text() && (from == "waiting" || by == By::Owner) {
        return Ok(note);
    }
    Err(LedgerError::InvalidTransition {
        from: from.into(),
        to: to.text().into(),
    })
}

fn decide(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    note: &NoteRecord,
    decision: Decision,
    by: By<'_>,
) -> Result<()> {
    let now = ledger.now();
    let (who, sessions) = match by {
        By::Owner => ("owner", &[][..]),
        By::System => ("system", &[][..]),
        By::Sessions(sessions) => ("sessions", sessions),
    };
    tx.execute(
        "INSERT INTO memory_decisions (project_id, content_sha256, note_id, decision, decided_by, sessions_json, decided_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            note.project_id,
            note.content_sha256,
            note.note_id,
            decision.text(),
            who,
            super::list_text(sessions),
            now
        ],
    )?;
    settle::settle(tx, &note.project_id, &now)
}

fn refuse(message: impl Into<String>) -> LedgerError {
    LedgerError::ApprovalRequired(message.into())
}

/// Two sessions are independent when the person held both of them in this project and neither is a fork of the other. What a
/// schedule, an evaluation or the harness itself said counts for nothing: it would confirm its own words.
fn check_sessions(tx: &Transaction<'_>, note: &NoteRecord, sessions: &[String]) -> Result<()> {
    if note.origin_id != "user" {
        return Err(refuse("only what a person said is confirmed by sessions"));
    }
    let mut roots = BTreeSet::new();
    for session in sessions {
        let mut id = session.clone();
        let mut is_first = false;
        for _ in 0..MAX_FORKS {
            let (parent, project, surface): (Option<String>, Option<String>, String) = tx
                .query_row(
                    "SELECT parent_session_id, project_id, surface FROM sessions WHERE session_id = ?1",
                    [&id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?
                .ok_or_else(|| LedgerError::NotFound(format!("session {id}")))?;
            if project.as_deref() != Some(note.project_id.as_str()) {
                return Err(LedgerError::NotFound(format!("session {session}")));
            }
            if matches!(surface.as_str(), "cron" | "eval") {
                return Err(refuse("a session without a person confirms nothing"));
            }
            match parent {
                Some(parent) => id = parent,
                None => {
                    is_first = true;
                    break;
                }
            }
        }
        if !is_first {
            return Err(refuse(format!(
                "session {session} is a fork of too many forks to tell where it began"
            )));
        }
        check_somebody_spoke(tx, session)?;
        roots.insert(id);
    }
    if roots.len() < ENOUGH_SESSIONS {
        return Err(refuse(format!(
            "a claim needs {ENOUGH_SESSIONS} independent sessions, and here are {}",
            roots.len()
        )));
    }
    Ok(())
}

/// A session in which no person said anything may have been made only to have one more.
fn check_somebody_spoke(tx: &Transaction<'_>, session: &str) -> Result<()> {
    let is_empty: bool = tx.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM session_entries WHERE session_id = ?1 AND role IN ('user', 'steer'))",
        [session],
        |row| row.get(0),
    )?;
    if is_empty {
        return Err(refuse(format!("nobody said anything in session {session}")));
    }
    Ok(())
}

/// Sessions do not settle a question that has another answer already. A person does. Another answer has the same subject, or this
/// note names it as the one that it corrects.
fn check_no_contradiction(ledger: &Ledger, tx: &Transaction<'_>, note: &NoteRecord) -> Result<()> {
    let other: Option<String> = tx
        .query_row(
            "SELECT o.note_id FROM memory_notes n JOIN memory_notes o
               ON o.project_id = n.project_id AND o.note_id <> n.note_id
                 AND (o.about_key = n.about_key OR o.note_id IN (SELECT value FROM json_each(n.replaces_json)))
             WHERE n.note_id = ?1 AND o.content_sha256 <> n.content_sha256
               AND (o.valid_to IS NULL OR o.valid_to > ?2)
             ORDER BY o.note_id LIMIT 1",
            [&note.note_id, &ledger.now()],
            |row| row.get(0),
        )
        .optional()?;
    match other {
        Some(id) => Err(refuse(format!(
            "note {id} gives another answer; a person decides"
        ))),
        None => Ok(()),
    }
}
