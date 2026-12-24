//! Pending approvals: a person must decide before a risky effect runs. A decision works once, for the exact
//! content, and only before it expires (plan Appendix A "Approval and effect", Appendix B). The ledger stores
//! the record and its MAC; the kernel computes the MAC and checks it.

use crate::blobs;
use crate::clock::utc_input;
use crate::codec::{canonical, digest, enum_of, parse_stored, text_of};
use crate::effects::{self, EffectRecord, NewEffect};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::runs;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The kinds of approval that the plan defines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalKind {
    /// A tool that runs something.
    ToolExec,
    /// Merging a worktree.
    WorktreeMerge,
    /// An action outside the machine.
    ExternalAction,
    /// A screenshot.
    Screenshot,
}

/// The states of an approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalStatus {
    /// Waiting for a decision.
    Pending,
    /// Allowed.
    Approved,
    /// Refused.
    Denied,
    /// Its time ran out before a decision.
    Expired,
}

/// A decision that a person makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    /// Allow it.
    Approve,
    /// Refuse it.
    Deny,
}

/// A new approval request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewApproval {
    /// The session.
    pub session_id: String,
    /// What is asked.
    pub kind: ApprovalKind,
    /// A short description for the person.
    pub summary: String,
    /// The exact content that would be allowed. Its digest is stored.
    pub payload: Value,
    /// Who may decide.
    pub principal: String,
    /// The run it belongs to. Needed to consume it.
    pub run_id: Option<String>,
    /// The kind of the one effect that it allows, for example `file_write`. `None` for a decision that allows no effect.
    pub effect_kind: Option<String>,
    /// What it changes.
    pub target: String,
    /// The scopes it grants.
    pub scopes: Vec<String>,
    /// The policy version that asked.
    pub policy_version: String,
    /// A nonce, unique per approval.
    pub nonce: String,
    /// The MAC over the whole record, computed by the kernel.
    pub receipt_mac: String,
    /// When it stops being valid, in UTC.
    pub expires_at_utc: String,
    /// The base revision that it was made for. Refused if it changed.
    pub base_revision: Option<String>,
}

/// One stored approval.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalRecord {
    /// The approval.
    pub approval_id: String,
    /// The session.
    pub session_id: String,
    /// The kind.
    pub kind: ApprovalKind,
    /// The summary.
    pub summary: String,
    /// Digest of the exact payload.
    pub payload_sha256: String,
    /// Who may decide.
    pub principal: String,
    /// The run.
    pub run_id: Option<String>,
    /// The kind of the one effect that it allows, for example `file_write`. `None` for a decision that allows no effect.
    pub effect_kind: Option<String>,
    /// The target.
    pub target: String,
    /// The scopes.
    pub scopes: Vec<String>,
    /// The policy version.
    pub policy_version: String,
    /// The nonce.
    pub nonce: String,
    /// The MAC.
    pub receipt_mac: String,
    /// When it expires.
    pub expires_at_utc: String,
    /// Its status.
    pub status: ApprovalStatus,
    /// Which surface decided it.
    pub resolved_by_surface: Option<String>,
    /// The base revision.
    pub base_revision: Option<String>,
    /// When it was consumed. Set once.
    pub consumed_at_utc: Option<String>,
    /// When it was requested.
    pub created_at: String,
}

/// Stores a new approval as pending.
pub fn request(ledger: &Ledger, input: &NewApproval) -> Result<ApprovalRecord> {
    let expires_at_utc = utc_input("/expires_at_utc", &input.expires_at_utc)?;
    let now = ledger.now();
    let id = ledger.new_id("approval");
    ledger.write(|tx| {
        let nonce_used: i64 = tx.query_row(
            "SELECT count(*) FROM pending_approvals WHERE nonce = ?1",
            [&input.nonce],
            |row| row.get(0),
        )?;
        if nonce_used > 0 {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO pending_approvals (approval_id, session_id, kind, summary, payload_json, payload_sha256,
                 principal, run_id, effect_kind, target, scopes_json, policy_version, nonce, receipt_mac,
                 expires_at_utc, status, base_revision, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'pending', ?16, ?17)",
            params![
                id,
                input.session_id,
                text_of(&input.kind)?,
                input.summary,
                canonical(&input.payload),
                digest(&input.payload),
                input.principal,
                input.run_id,
                input.effect_kind,
                input.target,
                canonical(&serde_json::to_value(&input.scopes).map_err(|e| LedgerError::Internal(e.to_string()))?),
                input.policy_version,
                input.nonce,
                input.receipt_mac,
                expires_at_utc,
                input.base_revision,
                now
            ],
        )?;
        blobs::refer_in(tx, "evidence", &id, [&input.payload])?;
        load(tx, &id)
    })
}

/// Pending approvals that have not yet expired, for one run when given.
pub fn list_pending(ledger: &Ledger, run_id: Option<&str>) -> Result<Vec<ApprovalRecord>> {
    let now = ledger.now();
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT approval_id FROM pending_approvals
             WHERE status = 'pending' AND expires_at_utc > ?1 AND (?2 IS NULL OR run_id = ?2)
             ORDER BY created_at, approval_id",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![now, run_id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

/// Reads one approval.
pub fn get(ledger: &Ledger, approval_id: &str) -> Result<ApprovalRecord> {
    ledger.read(|connection| load_on(connection, approval_id))
}

/// Decides a pending approval. Only one decision can win: a second decision, or one from someone else who
/// is not the principal, does not change the record. A decision after the expiry is refused and the record
/// becomes expired. A yes for a run that has ended is refused, because nothing could come of it.
pub fn decide(
    ledger: &Ledger,
    approval_id: &str,
    decision: Decision,
    principal: &str,
    surface: &str,
) -> Result<ApprovalRecord> {
    let now = ledger.now();
    let to = match decision {
        Decision::Approve => ApprovalStatus::Approved,
        Decision::Deny => ApprovalStatus::Denied,
    };
    let result = ledger.write(|tx| {
        let current = load(tx, approval_id)?;
        if current.principal != principal {
            return Err(LedgerError::ApprovalRequired(
                "this approval is for another principal".into(),
            ));
        }
        if current.status != ApprovalStatus::Pending {
            return Err(LedgerError::CommandConflict);
        }
        if current.expires_at_utc <= now {
            // The refusal rolls this transaction back; the expiry is recorded by `mark_expired` below.
            return Err(LedgerError::ApprovalExpired);
        }
        if let (Decision::Approve, Some(run_id)) = (decision, &current.run_id) {
            let run = runs::load(tx, run_id)?;
            if runs::is_terminal(run.state) {
                return Err(LedgerError::InvalidTransition {
                    from: text_of(&run.state)?,
                    to: text_of(&to)?,
                });
            }
        }
        // The compare-and-set: only a row that is still pending changes.
        let changed = tx.execute(
            "UPDATE pending_approvals SET status = ?2, resolved_by_surface = ?3
             WHERE approval_id = ?1 AND status = 'pending'",
            params![approval_id, text_of(&to)?, surface],
        )?;
        if changed != 1 {
            return Err(LedgerError::CommandConflict);
        }
        load(tx, approval_id)
    });
    if let Err(LedgerError::ApprovalExpired) = result {
        mark_expired(ledger, approval_id)?;
    }
    result
}

/// Records that an unused approval ran out of time, so that it stays so when the clock goes back. Its own transaction,
/// so that the refusal does not undo it.
fn mark_expired(ledger: &Ledger, approval_id: &str) -> Result<()> {
    ledger.write_with(Space::Reserve, |tx| {
        tx.execute(
            "UPDATE pending_approvals SET status = 'expired'
             WHERE approval_id = ?1 AND status IN ('pending', 'approved') AND consumed_at_utc IS NULL",
            [approval_id],
        )?;
        Ok(())
    })
}

/// The unused approvals whose time has passed.
const DUE: &str =
    "status IN ('pending', 'approved') AND consumed_at_utc IS NULL AND expires_at_utc <= ?1";

/// Marks every unused approval whose time has passed as expired. Returns how many changed. The kernel calls it every few seconds,
/// so it looks first: a write waits for the drive also when it changes nothing.
pub fn expire_due(ledger: &Ledger) -> Result<usize> {
    let now = ledger.now();
    let is_due: bool = ledger.read(|connection| {
        let query = format!("SELECT EXISTS (SELECT 1 FROM pending_approvals WHERE {DUE})");
        Ok(connection.query_row(&query, [&now], |row| row.get(0))?)
    })?;
    if !is_due {
        return Ok(0);
    }
    ledger.write(|tx| {
        let change = format!("UPDATE pending_approvals SET status = 'expired' WHERE {DUE}");
        Ok(tx.execute(&change, [now])?)
    })
}

/// Uses an approved decision once, to prepare the one effect it allows. The payload digest, the kind of the effect, its
/// target and the base revision must all match what was approved, and the caller must hold the lease of the run. The effect and the consumption commit together.
pub fn consume(
    ledger: &Ledger,
    approval_id: &str,
    lease_epoch: i64,
    expected_payload_sha256: &str,
    current_base: Option<&str>,
    effect: &NewEffect,
) -> Result<EffectRecord> {
    let now = ledger.now();
    let result = ledger.write(|tx| {
        let approval = load(tx, approval_id)?;
        match approval.status {
            ApprovalStatus::Approved => {}
            ApprovalStatus::Pending => {
                return Err(LedgerError::ApprovalRequired("the approval has no decision yet".into()));
            }
            ApprovalStatus::Denied => {
                return Err(LedgerError::InvalidTransition {
                    from: "denied".into(),
                    to: "consumed".into(),
                });
            }
            ApprovalStatus::Expired => return Err(LedgerError::ApprovalExpired),
        }
        if approval.consumed_at_utc.is_some() {
            return Err(LedgerError::CommandConflict);
        }
        if approval.expires_at_utc <= now {
            return Err(LedgerError::ApprovalExpired);
        }
        if approval.payload_sha256 != expected_payload_sha256 {
            return Err(LedgerError::ContractRule {
                path: "/payload_sha256".into(),
                message: "the content differs from the approved content".into(),
            });
        }
        if approval.effect_kind.as_deref() != Some(effect.kind.as_str()) {
            return Err(LedgerError::ContractRule {
                path: "/kind".into(),
                message: "the effect is of another kind than the one approved".into(),
            });
        }
        if approval.target != effect.target {
            return Err(LedgerError::ContractRule {
                path: "/target".into(),
                message: "the effect changes a different target than the one approved".into(),
            });
        }
        if approval.base_revision.is_some() && approval.base_revision.as_deref() != current_base {
            return Err(LedgerError::StaleBase);
        }
        let run_id = approval.run_id.clone().ok_or_else(|| LedgerError::ContractRule {
            path: "/run_id".into(),
            message: "an approval for an effect names its run".into(),
        })?;
        // The approval gives no authority of its own: only the worker that holds the lease of the run may use it, and
        // a run that has ended gets no new effect.
        effects::check_open_run(tx, &run_id, lease_epoch)?;
        effects::check_may_act(runs::load(tx, &run_id)?.state)?;
        let mut linked = effect.clone();
        linked.approval_id = Some(approval_id.to_owned());
        let effect_id = effects::insert_prepared(ledger, tx, &run_id, &linked, &now)?;
        let changed = tx.execute(
            "UPDATE pending_approvals SET consumed_at_utc = ?2 WHERE approval_id = ?1 AND consumed_at_utc IS NULL",
            params![approval_id, now],
        )?;
        if changed != 1 {
            return Err(LedgerError::CommandConflict);
        }
        effects::get_in(tx, &effect_id)
    });
    if let Err(LedgerError::ApprovalExpired) = result {
        mark_expired(ledger, approval_id)?;
    }
    result
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<ApprovalRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<ApprovalRecord> {
    let row = connection
        .query_row(
            "SELECT approval_id, session_id, kind, summary, payload_sha256, principal, run_id, target, scopes_json,
                    policy_version, nonce, receipt_mac, expires_at_utc, status, resolved_by_surface, base_revision,
                    consumed_at_utc, created_at, effect_kind
             FROM pending_approvals WHERE approval_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, String>(11)?,
                    row.get::<_, String>(12)?,
                    row.get::<_, String>(13)?,
                    row.get::<_, Option<String>>(14)?,
                    row.get::<_, Option<String>>(15)?,
                    row.get::<_, Option<String>>(16)?,
                    (row.get::<_, String>(17)?, row.get::<_, Option<String>>(18)?),
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("approval {id}")))?;
    let scopes: Value = parse_stored(&row.8)?;
    Ok(ApprovalRecord {
        approval_id: row.0,
        session_id: row.1,
        kind: enum_of(&row.2)?,
        summary: row.3,
        payload_sha256: row.4,
        principal: row.5,
        run_id: row.6,
        target: row.7,
        scopes: serde_json::from_value(scopes).map_err(|e| LedgerError::Corrupt(e.to_string()))?,
        policy_version: row.9,
        nonce: row.10,
        receipt_mac: row.11,
        expires_at_utc: row.12,
        status: enum_of(&row.13)?,
        resolved_by_surface: row.14,
        base_revision: row.15,
        consumed_at_utc: row.16,
        created_at: row.17.0,
        effect_kind: row.17.1,
    })
}
