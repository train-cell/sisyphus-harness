//! The rows behind the approvals of `harness-trust` (M1.2). That crate seals each record with a key that the ledger does not
//! have, and the seal covers every member. So the record is kept here exactly as it was given, beside the row of Appendix A
//! that people and runs read, and both change in one transaction.
//!
//! A right seal cannot show that a row is an old one. So the ledger must not go back in time: see [`check_mark`].

use crate::approvals::ApprovalStatus as RowStatus;
use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, from_stored, text_of, to_json};
use crate::effects::{self, EffectRecord, NewEffect};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::runs;
use harness_protocol::contracts_generated::eval_generated::{ApprovalRecord, ApprovalStatus};
use harness_protocol::contracts_generated::run_generated::EffectState;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;

/// The rows that wait for an answer or for their one use.
const IS_OPEN: &str = "p.status IN ('pending', 'approved') AND p.consumed_at_utc IS NULL";

/// A record as it was sealed. `bound` is what `harness-trust` seals beside the members of the contract; the ledger keeps it and
/// reads nothing in it. A record with the first form of the seal has none.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub record: ApprovalRecord,
    pub bound: Option<Value>,
}

/// The rows that a question found. One that is no record any more does not keep anybody from the others.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Rows {
    pub good: Vec<Row>,
    /// The IDs of the others.
    pub unreadable: Vec<String>,
}

/// A record, and whether the ledger has ended it. The ledger has no key, so it ends an approval in its own row and leaves the
/// sealed text alone. Whichever of the two says "over" is right.
#[derive(Debug, Clone, PartialEq)]
pub struct Stored {
    pub row: Row,
    pub is_ended: bool,
}

/// The effect that an approval is used for, and the lease of the worker that uses it.
#[derive(Debug, Clone, Copy)]
pub struct Use<'a> {
    pub lease_epoch: i64,
    pub effect: &'a NewEffect,
}

/// Adds a new record. Its number and its nonce must never have been there before.
pub fn insert(ledger: &Ledger, row: &Row) -> Result<()> {
    let Row { record, bound } = row;
    let value = to_json(record)?;
    let expires_at = utc_input("/expires_at_utc", &record.expires_at_utc.0)?;
    let created_at = utc_input("/created_at", &record.created_at.0)?;
    let payload = Value::Object(record.payload.clone());
    ledger.write(|tx| {
        let taken: i64 = tx.query_row(
            "SELECT count(*) FROM pending_approvals WHERE approval_id = ?1 OR nonce = ?2",
            params![record.approval_id.0, record.nonce],
            |row| row.get(0),
        )?;
        if taken > 0 {
            return Err(LedgerError::CommandConflict);
        }
        let session: i64 = tx.query_row(
            "SELECT count(*) FROM sessions WHERE session_id = ?1",
            [&record.session_id.0],
            |row| row.get(0),
        )?;
        if session == 0 {
            return Err(LedgerError::NotFound("the session".into()));
        }
        if let Some(run) = &record.run_id {
            runs::load(tx, &run.0)?;
        }
        tx.execute(
            "INSERT INTO pending_approvals (approval_id, session_id, kind, summary, payload_json, payload_sha256,
                 principal, run_id, target, scopes_json, policy_version, nonce, receipt_mac, expires_at_utc, status,
                 base_revision, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                record.approval_id.0,
                record.session_id.0,
                text_of(&record.kind)?,
                record.summary,
                canonical(&payload),
                record.payload_sha256.0,
                record.principal.0,
                record.run_id.as_ref().map(|run| &run.0),
                record.target,
                canonical(&to_json(&record.scopes)?),
                record.policy_version.0,
                record.nonce,
                record.receipt_mac.0,
                expires_at,
                text_of(&record.status)?,
                record.base_revision,
                created_at
            ],
        )?;
        tx.execute(
            "INSERT INTO sealed_approvals (approval_id, record_json, bound_json, decision_revision)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                record.approval_id.0,
                canonical(&value),
                bound.as_ref().map(canonical),
                record.decision_revision
            ],
        )?;
        blobs::refer_in(tx, "evidence", &record.approval_id.0, [&payload])?;
        move_mark(ledger, tx)
    })
}

fn row_of(text: &str, bound: Option<&str>) -> Result<Row> {
    Ok(Row {
        record: from_stored(text)?,
        bound: bound.map(from_stored).transpose()?,
    })
}

/// One record, also one that is over.
pub fn load(ledger: &Ledger, approval_id: &str) -> Result<Option<Stored>> {
    let found: Option<(String, Option<String>, String)> = ledger.read(|connection| {
        Ok(connection
            .query_row(
                "SELECT s.record_json, s.bound_json, p.status
                 FROM sealed_approvals s JOIN pending_approvals p USING (approval_id) WHERE s.approval_id = ?1",
                [approval_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?)
    })?;
    found
        .map(|(text, bound, status)| {
            let row = row_of(&text, bound.as_deref())?;
            let is_ended = is_ended(&status, &row)?;
            Ok(Stored { row, is_ended })
        })
        .transpose()
}

fn is_ended(status: &str, row: &Row) -> Result<bool> {
    let is_over = status == text_of(&RowStatus::Expired)?;
    Ok(is_over && row.record.status != ApprovalStatus::Expired)
}

/// Every record that waits for its answer or its use, the oldest first.
pub fn open(ledger: &Ledger) -> Result<Rows> {
    find(ledger, IS_OPEN, [])
}

/// Every record of a run, the oldest first, also when it is over. One that the ledger has ended was never used, and it is not here.
pub fn of_run(ledger: &Ledger, run_id: &str) -> Result<Rows> {
    find(ledger, "p.run_id = ?1", [run_id])
}

fn find(ledger: &Ledger, which: &str, with: impl rusqlite::Params) -> Result<Rows> {
    type Text = (String, String, Option<String>, String);
    let texts: Vec<Text> = ledger.read(|connection| {
        let mut statement = connection.prepare(&format!(
            "SELECT s.approval_id, s.record_json, s.bound_json, p.status
             FROM sealed_approvals s JOIN pending_approvals p USING (approval_id)
             WHERE {which} ORDER BY p.created_at, p.approval_id"
        ))?;
        let rows = statement.query_map(with, |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })?;
    let mut rows = Rows::default();
    for (id, text, bound, status) in texts {
        match row_of(&text, bound.as_deref()) {
            Ok(row) if is_ended(&status, &row)? => {}
            Ok(row) => rows.good.push(row),
            Err(_) => rows.unreadable.push(id),
        }
    }
    Ok(rows)
}

/// Puts `to` in the place of `from`, when the stored row is still open and still has the revision and the seal of `from`.
/// False when it is not, and then nothing is written. With `used`, the one effect of the approval is prepared in the same
/// transaction, so there is no used approval without its effect and no second effect.
pub fn swap(ledger: &Ledger, from: &Row, to: &Row, used: Option<&Use<'_>>) -> Result<bool> {
    // An answer ends what has begun, so it may use the reserve on a full disk. A use begins something.
    let space = if used.is_some() {
        Space::Normal
    } else {
        Space::Reserve
    };
    swap_with(ledger, space, from, to, |tx| match used {
        Some(used) => prepare(ledger, tx, &to.record, used).map(|_| ()),
        None => Ok(()),
    })
}

/// The same for a yes that only opens the way: what it allows has effects of its own. So the one of the approval is done with its use, and no run
/// waits because of it.
pub fn swap_done(ledger: &Ledger, from: &Row, to: &Row, used: &Use<'_>) -> Result<bool> {
    swap_with(ledger, Space::Normal, from, to, |tx| {
        let effect_id = prepare(ledger, tx, &to.record, used)?;
        effects::set_state(tx, &effect_id, EffectState::Confirmed, &ledger.now())
    })
}

/// The same with whatever has to be written in the same transaction. When that is refused, nothing is written.
pub fn swap_with(
    ledger: &Ledger,
    space: Space,
    from: &Row,
    to: &Row,
    also: impl FnOnce(&Transaction<'_>) -> Result<()>,
) -> Result<bool> {
    let bound = to.bound.as_ref().map(canonical);
    let (from, to) = (&from.record, &to.record);
    let text = canonical(&to_json(to)?);
    let consumed_at = to
        .consumed_at_utc
        .as_ref()
        .map(|time| utc_input("/consumed_at_utc", &time.0))
        .transpose()?;
    ledger.write_with(space, |tx| {
        let changed = tx.execute(
            &format!(
                "UPDATE pending_approvals AS p
                 SET status = ?4, resolved_by_surface = ?5, consumed_at_utc = ?6, receipt_mac = ?7
                 WHERE p.approval_id = ?1 AND {IS_OPEN} AND p.receipt_mac = ?2
                   AND EXISTS (SELECT 1 FROM sealed_approvals s
                               WHERE s.approval_id = ?1 AND s.decision_revision = ?3)"
            ),
            params![
                from.approval_id.0,
                from.receipt_mac.0,
                from.decision_revision,
                text_of(&to.status)?,
                to.resolved_by_surface.as_ref().map(text_of).transpose()?,
                consumed_at,
                to.receipt_mac.0
            ],
        )?;
        if changed != 1 {
            return Ok(false);
        }
        tx.execute(
            "UPDATE sealed_approvals SET record_json = ?2, bound_json = ?3, decision_revision = ?4 WHERE approval_id = ?1",
            params![to.approval_id.0, text, bound, to.decision_revision],
        )?;
        let is_new_yes = from.status == ApprovalStatus::Pending && to.status == ApprovalStatus::Approved;
        if let (true, Some(run)) = (is_new_yes, &to.run_id) {
            let run = runs::load(tx, &run.0)?;
            if runs::is_terminal(run.state) {
                // Nothing could come of this yes.
                return Err(LedgerError::InvalidTransition {
                    from: text_of(&run.state)?,
                    to: text_of(&to.status)?,
                });
            }
        }
        also(tx)?;
        move_mark(ledger, tx)?;
        Ok(true)
    })
}

/// Writes the effect of an approval that is used right now.
fn prepare(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    to: &ApprovalRecord,
    used: &Use<'_>,
) -> Result<String> {
    let run = to
        .run_id
        .as_ref()
        .ok_or_else(|| LedgerError::ContractRule {
            path: "/run_id".into(),
            message: "an approval for an effect names its run".into(),
        })?;
    if used.effect.target != to.target {
        return Err(LedgerError::ContractRule {
            path: "/target".into(),
            message: "the effect changes a different target than the one approved".into(),
        });
    }
    // The approval gives no authority of its own: only the worker with the lease of an open run may use it.
    effects::check_open_run(tx, &run.0, used.lease_epoch)?;
    // Whatever could not begin would have used it up, so it is asked before the approval is gone.
    effects::check_may_act(runs::load(tx, &run.0)?.state)?;
    let mut effect = used.effect.clone();
    effect.approval_id = Some(to.approval_id.0.clone());
    effects::insert_prepared(ledger, tx, &run.0, &effect, &ledger.now())
}

/// The effect that an approval was used for.
pub fn effect_of(ledger: &Ledger, approval_id: &str) -> Result<Option<EffectRecord>> {
    let id: Option<String> = ledger.read(|connection| {
        Ok(connection
            .query_row(
                "SELECT effect_id FROM effects WHERE approval_id = ?1",
                [approval_id],
                |row| row.get(0),
            )
            .optional()?)
    })?;
    id.map(|id| effects::get(ledger, &id)).transpose()
}

/// Counts one try for somebody. False, and nothing is counted, when there were `limit` tries after `now_ms - window_ms`.
pub fn take_try(
    ledger: &Ledger,
    principal: &str,
    now_ms: i64,
    window_ms: i64,
    limit: u32,
) -> Result<bool> {
    let begin = now_ms.saturating_sub(window_ms);
    ledger.write_with(Space::Reserve, |tx| {
        tx.execute("DELETE FROM approval_tries WHERE at_ms <= ?1", [begin])?;
        let count: i64 = tx.query_row(
            "SELECT count(*) FROM approval_tries WHERE principal = ?1",
            [principal],
            |row| row.get(0),
        )?;
        let is_left = count < i64::from(limit);
        if is_left {
            tx.execute(
                "INSERT INTO approval_tries (principal, at_ms) VALUES (?1, ?2)",
                params![principal, now_ms],
            )?;
        }
        Ok(is_left)
    })
}

/// Forgets the tries of somebody who gave a right code.
pub fn clear_tries(ledger: &Ledger, principal: &str) -> Result<()> {
    ledger.write_with(Space::Reserve, |tx| {
        tx.execute(
            "DELETE FROM approval_tries WHERE principal = ?1",
            [principal],
        )?;
        Ok(())
    })
}

/// What a start found about the age of the ledger.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    /// The ledger is the one that wrote the mark, and not older than it.
    Kept,
    /// The ledger is older than its mark, or another file. This many open approvals were ended, and this many devices do not act for
    /// the owner any more until the owner says so again.
    WentBack { ended: usize, unmarked: usize },
}

/// The file beside the ledger, `state/approvals.mark`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkFile {
    lineage: String,
    changes: i64,
    /// The number of the ledger file on its disk. A copy has another one, also when its mark was copied with it.
    file: u64,
}

fn mark_path(ledger: &Ledger) -> PathBuf {
    ledger.path().with_file_name("approvals.mark")
}

fn stored_mark(connection: &Connection) -> Result<(String, i64)> {
    Ok(connection.query_row(
        "SELECT lineage, changes FROM approval_mark WHERE only_row = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

fn failed(error: &std::io::Error) -> LedgerError {
    if error.kind() == std::io::ErrorKind::StorageFull {
        LedgerError::LowDisk("the mark of the approvals has no room".into())
    } else {
        LedgerError::Internal(format!(
            "the mark of the approvals cannot be written: {error}"
        ))
    }
}

fn write_mark(ledger: &Ledger, lineage: String, changes: i64) -> Result<()> {
    let path = mark_path(ledger);
    let write = || -> std::io::Result<()> {
        let mark = MarkFile {
            lineage,
            changes,
            file: fs::metadata(ledger.path())?.ino(),
        };
        let next = path.with_extension("mark.next");
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&next)?;
        file.write_all(&serde_json::to_vec(&mark)?)?;
        if ledger.waits_for_the_drive() {
            file.sync_all()?;
        }
        fs::rename(&next, &path)
    };
    write().map_err(|error| failed(&error))
}

/// Counts a change of the approvals, or of who may answer them, in its transaction. The mark is written before the commit: after a crash in between it is
/// ahead of the ledger, and the next start ends the open approvals. The other order could leave a yes that works twice.
pub(crate) fn move_mark(ledger: &Ledger, tx: &Transaction<'_>) -> Result<()> {
    tx.execute("UPDATE approval_mark SET changes = changes + 1", [])?;
    let (lineage, changes) = stored_mark(tx)?;
    write_mark(ledger, lineage, changes)
}

/// Looks whether the ledger went back in time, for example because a backup was put in its place, and ends every open approval
/// then: a yes that was used after the backup was made would work a second time. The marks of the devices go too, because the owner
/// may have taken one back since. The kernel calls this at each start, before it
/// serves. What it cannot see is a computer that goes back as a whole, with its files under their old numbers.
pub fn check_mark(ledger: &Ledger) -> Result<Mark> {
    let (lineage, changes) = ledger.read(stored_mark)?;
    let file = fs::metadata(ledger.path())
        .map_err(|error| failed(&error))?
        .ino();
    let mark = match fs::read(mark_path(ledger)) {
        Ok(text) => serde_json::from_slice::<MarkFile>(&text).ok(),
        // A ledger that never had an approval has no mark yet.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && changes == 0 => {
            write_mark(ledger, lineage, changes)?;
            return Ok(Mark::Kept);
        }
        Err(_) => None,
    };
    let is_kept = mark.as_ref().is_some_and(|mark| {
        mark.lineage == lineage && mark.changes <= changes && mark.file == file
    });
    if is_kept {
        return Ok(Mark::Kept);
    }
    let (ended, unmarked) = ledger.write_with(Space::Reserve, |tx| {
        let ended = tx.execute(
            "UPDATE pending_approvals SET status = 'expired'
             WHERE status IN ('pending', 'approved') AND consumed_at_utc IS NULL",
            [],
        )?;
        let unmarked = tx.execute(
            "UPDATE paired_devices SET owner_mark = NULL WHERE owner_mark IS NOT NULL",
            [],
        )?;
        // Above both counts, so that no older mark fits this ledger again.
        let above = mark.map_or(changes, |mark| mark.changes.max(changes));
        tx.execute("UPDATE approval_mark SET changes = ?1", [above])?;
        move_mark(ledger, tx)?;
        Ok((ended, unmarked))
    })?;
    Ok(Mark::WentBack { ended, unmarked })
}
