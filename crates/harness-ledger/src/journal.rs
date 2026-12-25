//! Promotion journal: the intent of a switch of artifact, written before the switch. On restart each open row
//! is compared with the disk by digest: the new digest means switched, the old one means reverted, anything
//! else means it needs a person (plan Appendix A "Durable rules", recovery protocol).

use crate::codec::{check_id, enum_of, is_sha256_hex, text_of};
use crate::error::{LedgerError, Result, is_unreadable};
use crate::evolution::look::Rules;
use crate::evolution::rollout;
use crate::ledger::{Ledger, Space};
use crate::migrate::sha256_hex;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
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

/// Writes the intent of a switch before it runs. A switch that brings a change is only begun when the change may still take this step: whoever
/// has said no since the last check is heard here. A switch without a change goes back, and that works on low disk too.
pub fn prepare(
    ledger: &Ledger,
    artifact_id: &str,
    candidate_id: Option<&str>,
    old_sha256: Option<&str>,
    new_sha256: &str,
) -> Result<JournalRow> {
    let now = ledger.now();
    let id = ledger.new_id("journal");
    let space = if candidate_id.is_some() {
        Space::Normal
    } else {
        Space::Reserve
    };
    // Whoever sees the row sees that somebody works on it.
    ledger.switching().insert(id.clone());
    let made = ledger.write_with(space, |tx| {
        if let Some(candidate_id) = candidate_id {
            rollout::check_switch(tx, candidate_id, artifact_id, old_sha256, new_sha256)?;
        }
        tx.execute(
            "INSERT INTO promotion_journal (journal_id, artifact_id, candidate_id, old_sha256, new_sha256, state, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'prepared', ?6)",
            params![id, artifact_id, candidate_id, old_sha256, new_sha256, now],
        )?;
        load(tx, &id)
    });
    if made.is_err() {
        let_go(ledger, &id);
    }
    made
}

/// Nobody in this program works on this switch any more, whether it is at its end or not.
pub fn let_go(ledger: &Ledger, journal_id: &str) {
    ledger.switching().remove(journal_id);
}

/// Moves a row to a new state, if the table allows it. When a switch is done, the change that it brought or took away has its new state in
/// the same transaction, so a program that is killed never leaves the two apart.
pub fn move_to(ledger: &Ledger, journal_id: &str, to: JournalState) -> Result<JournalRow> {
    settle(ledger, journal_id, to, None).map(|settled| settled.row)
}

/// What a move of a row has met.
#[derive(Debug, Clone, PartialEq)]
pub struct Settled {
    pub row: JournalRow,
    /// The changes that were moved by their columns alone, because something else in their record does not read.
    pub unreadable: Vec<String>,
}

/// `move_to`, for whoever tells people what does not read. With the rules of a canary its sessions are looked at once more, in the transaction
/// that would bring the change into use: they went on while the files were switched. When they speak against it, the change has ended, the row
/// stays open, and the answer is the one that a no would give, so the store puts the version from before back.
pub fn settle(
    ledger: &Ledger,
    journal_id: &str,
    to: JournalState,
    watch: Option<&Rules>,
) -> Result<Settled> {
    let now = ledger.now();
    // The switch has begun: its row can be settled on low disk too.
    let settled = ledger.write_with(Space::Reserve, |tx| {
        let current = load(tx, journal_id)?;
        if !allowed(current.state, to) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&current.state)?,
                to: text_of(&to)?,
            });
        }
        if let (JournalState::Finalized, Some(rules)) = (to, watch)
            && rollout::is_worse_in(ledger, tx, &current, rules)?
        {
            return Ok(None);
        }
        tx.execute(
            "UPDATE promotion_journal SET state = ?2, updated_at = ?3 WHERE journal_id = ?1",
            params![journal_id, text_of(&to)?, now],
        )?;
        let unreadable = if to == JournalState::Finalized {
            rollout::switched_in(ledger, tx, &current, watch)?
        } else {
            Vec::new()
        };
        Ok(Some(Settled {
            row: load(tx, journal_id)?,
            unreadable,
        }))
    })?;
    if to != JournalState::Switched {
        let_go(ledger, journal_id);
    }
    settled.ok_or_else(|| LedgerError::InvalidTransition {
        from: "rolled_back".into(),
        to: "promoted".into(),
    })
}

/// A part has to go to this version, and it is the live one already: whoever moved it could not write it down. So this is written now, with
/// everything that belongs to the end of a switch.
pub fn follow(
    ledger: &Ledger,
    artifact_id: &str,
    live_sha256: Option<&str>,
    watch: Option<&Rules>,
) -> Result<()> {
    let now = ledger.now();
    let row = JournalRow {
        journal_id: ledger.new_id("journal"),
        artifact_id: artifact_id.to_owned(),
        candidate_id: None,
        old_sha256: None,
        new_sha256: live_sha256.map_or_else(nothing, str::to_owned),
        state: JournalState::Finalized,
    };
    ledger.write_with(Space::Reserve, |tx| {
        let before = line_on(tx, artifact_id)?.pop();
        tx.execute(
            "INSERT INTO promotion_journal (journal_id, artifact_id, old_sha256, new_sha256, state, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'finalized', ?5)",
            params![row.journal_id, artifact_id, before.map(|before| before.sha256), row.new_sha256, now],
        )?;
        rollout::switched_in(ledger, tx, &row, watch).map(drop)
    })
}

/// Whether this program switches the files of this change now. A switch that another start has left does not count: nobody goes on with it, so
/// whoever ends its change ends it too.
pub fn is_under_way(ledger: &Ledger, connection: &Connection, candidate_id: &str) -> Result<bool> {
    let mut statement = connection.prepare_cached(
        "SELECT journal_id FROM promotion_journal WHERE candidate_id = ?1 AND state NOT IN ('finalized', 'reverted')",
    )?;
    let rows = statement.query_map([candidate_id], |row| Ok(row.get::<_, String>(0).ok()))?;
    let rows: Vec<Option<String>> = rows.collect::<rusqlite::Result<_>>()?;
    let switching = ledger.switching();
    Ok(rows.iter().flatten().any(|id| switching.contains(id)))
}

/// A switch that was cut off and that nobody goes on with. What lies in the live folder of its part can be anything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Left {
    pub journal_id: Option<String>,
    pub artifact_id: String,
    /// The change that it was to bring. `None` for a way back.
    pub candidate_id: Option<String>,
    pub is_way_back: bool,
    pub safe: Safe,
}

/// The version that nobody has said no to: the one from before, and for a way back the one that it leads to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Safe {
    Version(String),
    /// The part was not there.
    Nothing,
    /// The row does not say it any more.
    Unknown,
}

/// The switches that were cut off, the oldest first. A row that does not even name its part says nothing to anybody. The next start closes
/// it (`mend_open`).
pub fn left_on(ledger: &Ledger, connection: &Connection) -> Result<Vec<Left>> {
    let mut statement = connection.prepare_cached(
        "SELECT journal_id, artifact_id, candidate_id, candidate_id IS NULL, old_sha256, old_sha256 IS NULL, new_sha256
         FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted') ORDER BY rowid",
    )?;
    let rows = statement.query_map([], |row| {
        let word = |at: usize| row.get::<_, String>(at).ok();
        let name = |at: usize| word(at).filter(|id| check_id("/id", id).is_ok());
        let (is_way_back, was_not_there): (bool, bool) = (row.get(3)?, row.get(5)?);
        let safe = match word(if is_way_back { 6 } else { 4 }) {
            Some(sha256) if is_nothing(&sha256) => Safe::Nothing,
            Some(sha256) if is_sha256_hex(&sha256) => Safe::Version(sha256),
            None if !is_way_back && was_not_there => Safe::Nothing,
            _ => Safe::Unknown,
        };
        Ok(name(1).map(|artifact_id| Left {
            journal_id: name(0),
            artifact_id,
            candidate_id: name(2),
            is_way_back,
            safe,
        }))
    })?;
    let rows: Vec<Option<Left>> = rows.collect::<rusqlite::Result<_>>()?;
    let switching = ledger.switching();
    let is_known = |id: &String| switching.contains(id);
    let is_left = |one: &Left| !one.journal_id.as_ref().is_some_and(is_known);
    Ok(rows.into_iter().flatten().filter(is_left).collect())
}

/// `left_on`, for whoever holds no connection.
pub fn left(ledger: &Ledger) -> Result<Vec<Left>> {
    ledger.read(|connection| left_on(ledger, connection))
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

/// A version that an artifact has, or had before the one that it has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Live {
    pub sha256: String,
    /// The change that brought it.
    pub candidate_id: Option<String>,
}

/// The digest of an empty list of files. A switch to it takes the part away (`harness_store::artifacts::nothing_digest`).
#[must_use]
pub fn nothing() -> String {
    sha256_hex("[]")
}

#[must_use]
pub fn is_nothing(sha256: &str) -> bool {
    sha256 == nothing()
}

/// The versions that lead to the live one, the oldest first and the live one last. Who goes back to a version leaves what came after it,
/// so a version that was taken back is not in here. Empty when the part is not there.
pub fn line_on(connection: &rusqlite::Connection, artifact_id: &str) -> Result<Vec<Live>> {
    line_before(connection, artifact_id, i64::MAX)
}

/// The same as it was before this row.
pub(crate) fn line_before(
    connection: &rusqlite::Connection,
    artifact_id: &str,
    before_row: i64,
) -> Result<Vec<Live>> {
    let mut statement = connection.prepare_cached(
        "SELECT candidate_id, old_sha256, new_sha256 FROM promotion_journal
         WHERE artifact_id = ?1 AND state = 'finalized' AND rowid < ?2 ORDER BY rowid",
    )?;
    let mut rows = statement.query(params![artifact_id, before_row])?;
    let mut line: Vec<Live> = Vec::new();
    while let Some(row) = rows.next()? {
        let (candidate_id, old, sha256): (Option<String>, Option<String>, String) =
            (row.get(0)?, row.get(1)?, row.get(2)?);
        if is_nothing(&sha256) {
            line.clear();
            continue;
        }
        if let (true, Some(old)) = (line.is_empty(), old) {
            let first = Live {
                sha256: old,
                candidate_id: None,
            };
            line.push(first);
        }
        let back = line.iter().rposition(|one| one.sha256 == sha256);
        match back {
            Some(place) if candidate_id.is_none() => line.truncate(place + 1),
            _ => line.push(Live {
                sha256,
                candidate_id,
            }),
        }
    }
    Ok(line)
}

/// Every version that was live once and is not now, the newest first, at most so many.
pub fn were_live_on(
    connection: &rusqlite::Connection,
    artifact_id: &str,
    most: u32,
) -> Result<Vec<String>> {
    let mut statement = connection.prepare_cached(
        "SELECT sha256 FROM (
           SELECT new_sha256 AS sha256, rowid AS number FROM promotion_journal WHERE artifact_id = ?1 AND state = 'finalized'
           UNION ALL
           SELECT old_sha256, rowid - 1 FROM promotion_journal WHERE artifact_id = ?1 AND state = 'finalized' AND old_sha256 IS NOT NULL)
         GROUP BY sha256 ORDER BY max(number) DESC LIMIT ?2",
    )?;
    let rows = statement.query_map(params![artifact_id, most], |row| row.get::<_, String>(0))?;
    let live = line_on(connection, artifact_id)?.pop();
    let mut found = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    found.retain(|sha256| {
        !is_nothing(sha256) && live.as_ref().is_none_or(|live| live.sha256 != *sha256)
    });
    Ok(found)
}

/// `line_on`, for whoever holds no connection.
pub fn line(ledger: &Ledger, artifact_id: &str) -> Result<Vec<Live>> {
    ledger.read(|connection| line_on(connection, artifact_id))
}

/// One row.
pub fn get(ledger: &Ledger, journal_id: &str) -> Result<JournalRow> {
    ledger.read(|connection| load_on(connection, journal_id))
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

/// An open row that did not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mended {
    pub artifact_id: Option<String>,
    pub candidate_id: Option<String>,
    /// Its change, or what is live, says from which version to which one the switch went. Without that the row is closed, and what is live
    /// stays live.
    pub is_whole_again: bool,
}

/// A part as it lies on the disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnDisk {
    pub artifact_id: String,
    /// The live version. `None`: the part is not there.
    pub pointer: Option<String>,
    /// The version whose files are in the live folder, and `nothing` when no folder is there. `None`: they are not the ones of a version.
    pub files: Option<String>,
}

/// Puts the open rows in order that do not read, before anybody goes on with them. A row that stayed as it is would close its part for ever,
/// also for the way back. `on_disk` gives the parts of the store, and is asked only when there is such a row.
pub fn mend_open(ledger: &Ledger, on_disk: impl FnOnce() -> Vec<OnDisk>) -> Result<Vec<Mended>> {
    // Almost every start finds nothing here, and then it writes nothing.
    if ledger.read(damaged_on)?.is_empty() {
        return Ok(Vec::new());
    }
    let parts = on_disk();
    let now = ledger.now();
    ledger.write_with(Space::Reserve, |tx| {
        let rows = damaged_on(tx)?.into_iter();
        rows.map(|number| mend_in(tx, number, &ledger.new_id("journal"), &now, &parts))
            .collect()
    })
}

/// The open rows that do not read, by their place in the table.
fn damaged_on(connection: &Connection) -> Result<Vec<i64>> {
    let mut statement = connection.prepare(
        "SELECT rowid, journal_id FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted') ORDER BY rowid",
    )?;
    let rows: Vec<(i64, Option<String>)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1).ok())))?
        .collect::<rusqlite::Result<_>>()?;
    let mut damaged = Vec::new();
    for (number, id) in rows {
        let is_well = match id.map(|id| load_on(connection, &id)) {
            Some(Ok(row)) => is_whole(&row),
            Some(Err(error)) if !is_unreadable(&error) => return Err(error),
            _ => false,
        };
        if !is_well {
            damaged.push(number);
        }
    }
    Ok(damaged)
}

fn mend_in(
    tx: &Transaction<'_>,
    number: i64,
    id: &str,
    now: &str,
    parts: &[OnDisk],
) -> Result<Mended> {
    let sql = "SELECT artifact_id, candidate_id FROM promotion_journal WHERE rowid = ?1";
    // A name that does not read is told as none.
    let (artifact_id, candidate_id): (Option<String>, Option<String>) =
        tx.query_row(sql, [number], |row| Ok((row.get(0).ok(), row.get(1).ok())))?;
    let sql = "SELECT artifact_id, baseline_sha256, candidate_sha256 FROM evolution_candidates WHERE candidate_id = ?1";
    let of_the_change = tx.query_row(sql, [&candidate_id], |row| {
        Ok(JournalRow {
            journal_id: id.to_owned(),
            artifact_id: row.get(0)?,
            candidate_id: candidate_id.clone(),
            old_sha256: row.get(1)?,
            new_sha256: row.get(2)?,
            state: JournalState::Prepared,
        })
    });
    // intentionally ignored: a change that does not read either is the same as none.
    let mut row = of_the_change.ok().filter(is_whole);
    let is_named = |part: &&OnDisk| {
        artifact_id
            .as_ref()
            .is_none_or(|id| *id == part.artifact_id)
    };
    for part in parts.iter().filter(is_named) {
        if row.is_none() {
            row = from_disk(tx, number, id, part)?;
        }
    }
    if let Some(row) = &row {
        tx.execute(
            "UPDATE promotion_journal SET journal_id = ?2, artifact_id = ?3, candidate_id = ?4, old_sha256 = ?5, new_sha256 = ?6, updated_at = ?7
             WHERE rowid = ?1",
            params![number, id, row.artifact_id, row.candidate_id, row.old_sha256, row.new_sha256, now],
        )?;
    } else {
        tx.execute(
            "UPDATE promotion_journal SET state = 'reverted', updated_at = ?2 WHERE rowid = ?1",
            params![number, now],
        )?;
    }
    let is_whole_again = row.is_some();
    let (artifact_id, candidate_id) = match row {
        Some(row) => (Some(row.artifact_id), row.candidate_id),
        None => (artifact_id, candidate_id),
    };
    Ok(Mended {
        artifact_id,
        candidate_id,
        is_whole_again,
    })
}

/// The switch of which this part is in the middle, as the disk shows it, or `None`. The ledger knows what was live before. When something
/// else is live now, the switch has happened. When only the files are the ones of another version, it has not, and the recovery puts the
/// files of the live version back.
fn from_disk(
    tx: &Transaction<'_>,
    number: i64,
    id: &str,
    part: &OnDisk,
) -> Result<Option<JournalRow>> {
    let sql = "SELECT EXISTS (SELECT 1 FROM promotion_journal WHERE artifact_id = ?1 AND rowid != ?2 AND state NOT IN ('finalized', 'reverted'))";
    let is_told: bool = tx.query_row(sql, params![part.artifact_id, number], |row| row.get(0))?;
    let before = line_on(tx, &part.artifact_id)?.pop();
    let before = before.map_or_else(nothing, |live| live.sha256);
    let live = part.pointer.clone().unwrap_or_else(nothing);
    let new = if live == before {
        part.files.clone().filter(|files| *files != before)
    } else {
        Some(live)
    };
    let Some(new_sha256) = new.filter(|_| !is_told) else {
        return Ok(None);
    };
    let sql = "SELECT candidate_id FROM evolution_candidates
               WHERE artifact_id = ?1 AND candidate_sha256 = ?2 AND status IN ('canary', 'approved')";
    let brought = tx.query_row(sql, [&part.artifact_id, &new_sha256], |row| row.get(0));
    Ok(Some(JournalRow {
        journal_id: id.to_owned(),
        artifact_id: part.artifact_id.clone(),
        candidate_id: brought.optional()?,
        old_sha256: (!is_nothing(&before)).then_some(before),
        new_sha256,
        state: JournalState::Prepared,
    }))
}

fn is_whole(row: &JournalRow) -> bool {
    check_id("/artifact_id", &row.artifact_id).is_ok()
        && is_sha256_hex(&row.new_sha256)
        && row.old_sha256.as_deref().is_none_or(is_sha256_hex)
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
