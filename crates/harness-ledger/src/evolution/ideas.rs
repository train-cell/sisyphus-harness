//! Idea cards: outside ideas, kept with their source and license. The summary is untrusted text: it is kept
//! for reading and never run. An idea moves new → testing → adopted or rejected; a rejection needs a reason.

use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// The states of an idea.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaState {
    /// Just recorded.
    New,
    /// Being tested.
    Testing,
    /// Adopted. Final.
    Adopted,
    /// Rejected. Final.
    Rejected,
}

/// One idea card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IdeaCard {
    /// The card.
    pub idea_id: String,
    /// Where it came from.
    pub source_url: String,
    /// The version of the source.
    pub source_version: Option<String>,
    /// The license.
    pub license: Option<String>,
    /// The summary, untrusted.
    pub summary: String,
    /// Its state.
    pub state: IdeaState,
    /// Why it was rejected or adopted.
    pub reason: Option<String>,
    /// When it was recorded (UTC, RFC 3339).
    pub created_at: String,
}

/// Records an idea as new. The answer is the card as stored.
pub fn add(
    ledger: &Ledger,
    source_url: &str,
    source_version: Option<&str>,
    license: Option<&str>,
    summary: &str,
) -> Result<IdeaCard> {
    ledger.write(|tx| add_in(ledger, tx, source_url, source_version, license, summary))
}

/// The change of `add`, inside a transaction that the caller holds.
pub fn add_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    source_url: &str,
    source_version: Option<&str>,
    license: Option<&str>,
    summary: &str,
) -> Result<IdeaCard> {
    if !source_url.starts_with("https://") {
        return Err(LedgerError::ContractRule {
            path: "/source_url".into(),
            message: "an idea names a secure source".into(),
        });
    }
    let now = ledger.now();
    let id = ledger.new_id("idea");
    tx.execute(
        "INSERT INTO idea_cards (idea_id, source_url, source_version, license, summary, state, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'new', ?6)",
        params![id, source_url, source_version, license, summary, now],
    )?;
    load(tx, &id)
}

/// Moves an idea to a new state. Rejecting needs a reason. `expected` is the state the caller saw: another state
/// now is `ERR_STALE_BASE`.
pub fn move_to(
    ledger: &Ledger,
    idea_id: &str,
    to: IdeaState,
    reason: Option<&str>,
    expected: Option<IdeaState>,
) -> Result<IdeaCard> {
    ledger.write(|tx| move_to_in(tx, idea_id, to, reason, expected))
}

/// The change of `move_to`, inside a transaction that the caller holds.
pub fn move_to_in(
    tx: &Transaction<'_>,
    idea_id: &str,
    to: IdeaState,
    reason: Option<&str>,
    expected: Option<IdeaState>,
) -> Result<IdeaCard> {
    let current = load(tx, idea_id)?;
    if expected.is_some_and(|expected| expected != current.state) {
        return Err(LedgerError::StaleBase);
    }
    let allowed = matches!(
        (current.state, to),
        (IdeaState::New, IdeaState::Testing | IdeaState::Rejected)
            | (IdeaState::Testing, IdeaState::Adopted | IdeaState::Rejected)
    );
    if !allowed {
        return Err(LedgerError::InvalidTransition {
            from: state_text(current.state).into(),
            to: state_text(to).into(),
        });
    }
    if to == IdeaState::Rejected && reason.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/reason".into(),
            message: "a rejected idea has a reason".into(),
        });
    }
    tx.execute(
        "UPDATE idea_cards SET state = ?2, reason = COALESCE(?3, reason) WHERE idea_id = ?1",
        params![idea_id, state_text(to), reason],
    )?;
    load(tx, idea_id)
}

/// Reads one card.
pub fn get(ledger: &Ledger, idea_id: &str) -> Result<IdeaCard> {
    ledger.read(|connection| load_on(connection, idea_id))
}

fn state_text(state: IdeaState) -> &'static str {
    match state {
        IdeaState::New => "new",
        IdeaState::Testing => "testing",
        IdeaState::Adopted => "adopted",
        IdeaState::Rejected => "rejected",
    }
}

fn load(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<IdeaCard> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<IdeaCard> {
    connection
        .query_row(
            "SELECT idea_id, source_url, source_version, license, summary, state, reason, created_at FROM idea_cards WHERE idea_id = ?1",
            [id],
            |row| {
                let state: String = row.get(5)?;
                Ok(IdeaCard {
                    idea_id: row.get(0)?,
                    source_url: row.get(1)?,
                    source_version: row.get(2)?,
                    license: row.get(3)?,
                    summary: row.get(4)?,
                    state: match state.as_str() {
                        "testing" => IdeaState::Testing,
                        "adopted" => IdeaState::Adopted,
                        "rejected" => IdeaState::Rejected,
                        _ => IdeaState::New,
                    },
                    reason: row.get(6)?,
                    created_at: row.get(7)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("idea {id}")))
}
