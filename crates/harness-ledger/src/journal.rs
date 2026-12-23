//! Promotion journal: the intent of a switch of artifact, written before the switch. On restart each open row
//! is compared with the disk by digest: the new digest means switched, the old one means reverted, anything
//! else means it needs a person (plan Appendix A "Durable rules", recovery protocol).

use crate::codec::{enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// The states of a switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JournalState {
    /// Intent written; the switch has not run.
    Prepared,
    /// The new version is in place.
    Switched,
    /// Settled. Final.
    Finalized,
    /// Put back to the old version. Final.
    Reverted,
    /// Not clear; a person decides.
    NeedsReview,
}

/// One journal row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JournalRow {
    /// The row.
    pub journal_id: String,
    /// The artifact.
    pub artifact_id: String,
    /// The candidate, if any.
    pub candidate_id: Option<String>,
    /// The digest before.
    pub old_sha256: Option<String>,
    /// The digest after.
    pub new_sha256: String,
    /// The state.
    pub state: JournalState,
}

/// True when the journal allows the move. Recovery makes two of these moves: a crash after the pointer was replaced
/// leaves a `Prepared` row that is finalized at once, and a row that still needs a review is looked at again at every
/// start. The store has the same table (`harness_store::ports::transition`), and a kernel test compares the two.
#[must_use]
pub fn allowed(from: JournalState, to: JournalState) -> bool {
    use JournalState::{Finalized, NeedsReview, Prepared, Reverted, Switched};
    matches!(
        (from, to),
        (Prepared, Switched | Finalized | Reverted | NeedsReview)
            | (Switched, Finalized | Reverted | NeedsReview)
            | (NeedsReview, Finalized | Reverted | NeedsReview)
    )
}

/// Writes the intent of a switch before it runs.
pub fn prepare(
    ledger: &Ledger,
    artifact_id: &str,
    candidate_id: Option<&str>,
    old_sha256: Option<&str>,
    new_sha256: &str,
) -> Result<JournalRow> {
    let now = ledger.now();
    let id = ledger.new_id("journal");
    ledger.write(|tx| {
        tx.execute(
            "INSERT INTO promotion_journal (journal_id, artifact_id, candidate_id, old_sha256, new_sha256, state, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'prepared', ?6)",
            params![id, artifact_id, candidate_id, old_sha256, new_sha256, now],
        )?;
        load(tx, &id)
    })
}

/// Moves a row to a new state, if the table allows it.
pub fn move_to(ledger: &Ledger, journal_id: &str, to: JournalState) -> Result<JournalRow> {
    let now = ledger.now();
    // The switch has begun: its row can be settled on low disk too.
    ledger.write_with(Space::Reserve, |tx| {
        let current = load(tx, journal_id)?;
        if !allowed(current.state, to) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&current.state)?,
                to: text_of(&to)?,
            });
        }
        tx.execute(
            "UPDATE promotion_journal SET state = ?2, updated_at = ?3 WHERE journal_id = ?1",
            params![journal_id, text_of(&to)?, now],
        )?;
        load(tx, journal_id)
    })
}

/// Compares an open row with the digest found on disk and moves it: new digest → switched; old digest →
/// reverted; anything else → needs review. A row that is already settled is not changed.
pub fn reconcile(ledger: &Ledger, journal_id: &str, observed_sha256: &str) -> Result<JournalRow> {
    let current = ledger.read(|connection| load_on(connection, journal_id))?;
    let to = if observed_sha256 == current.new_sha256 {
        JournalState::Switched
    } else if Some(observed_sha256) == current.old_sha256.as_deref() {
        JournalState::Reverted
    } else {
        JournalState::NeedsReview
    };
    // A settled row is not changed, and a move the table does not allow leaves the row as it is.
    if current.state == to || !allowed(current.state, to) {
        return Ok(current);
    }
    move_to(ledger, journal_id, to)
}

/// The rows that are not settled yet. Recovery looks at these first.
pub fn open_rows(ledger: &Ledger) -> Result<Vec<JournalRow>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT journal_id FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted') ORDER BY updated_at, journal_id",
        )?;
        let ids: Vec<String> = statement
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<JournalRow> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<JournalRow> {
    connection
        .query_row(
            "SELECT journal_id, artifact_id, candidate_id, old_sha256, new_sha256, state FROM promotion_journal WHERE journal_id = ?1",
            [id],
            |row| {
                let state: String = row.get(5)?;
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, Option<String>>(3)?, row.get::<_, String>(4)?, state))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("journal row {id}")))
        .and_then(|row| {
            Ok(JournalRow {
                journal_id: row.0,
                artifact_id: row.1,
                candidate_id: row.2,
                old_sha256: row.3,
                new_sha256: row.4,
                state: enum_of(&row.5)?,
            })
        })
}
