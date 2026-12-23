//! Candidates: a proposed change to an artifact, moving through the states of plan §10.1. Each move has an
//! explicit table, and promotion has gates: an approved decision, an eval receipt, a conformance receipt for
//! the riskier rings, and proven economics (plan §10.3 and §10.5).

use crate::blobs;
use crate::codec::{canonical, enum_of, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The three modes of a candidate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Fixes a fault.
    RepairOptimize,
    /// Adds a capability.
    OrganicGrowth,
    /// Removes unused parts.
    HomeostasisPrune,
}

/// The trust ring that a change belongs to. The names are the ones the schema's CHECK lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrustRing {
    /// Ring 1: the harness's own code.
    #[serde(rename = "ring_1")]
    Ring1,
    /// Ring 2A: automatic, low risk.
    #[serde(rename = "ring_2a")]
    Ring2a,
    /// Ring 2B: needs a conformance receipt.
    #[serde(rename = "ring_2b")]
    Ring2b,
}

/// The states of a candidate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateStatus {
    /// Proposed.
    Staged,
    /// Under evaluation.
    Evaluating,
    /// Running in shadow.
    Shadow,
    /// Running for a share of sessions.
    Canary,
    /// Waiting for a person.
    AwaitingApproval,
    /// Allowed by a person.
    Approved,
    /// In use.
    Promoted,
    /// Refused. Final.
    Rejected,
    /// No clear result yet.
    Undecided,
    /// Taken back after promotion or canary. Final.
    RolledBack,
}

/// A candidate to propose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewCandidate {
    /// The candidate, when the caller has an ID.
    pub candidate_id: Option<String>,
    /// The mode.
    pub mode: Mode,
    /// The cluster of similar problems it addresses.
    pub cluster_id: String,
    /// The artifact it changes.
    pub artifact_id: String,
    /// The organ kind, if it is an organ.
    pub organ_kind: Option<String>,
    /// The artifact type.
    pub artifact_type: String,
    /// The trust ring.
    pub trust_ring: TrustRing,
    /// The digest of the baseline.
    pub baseline_sha256: Option<String>,
    /// The digest of the candidate.
    pub candidate_sha256: String,
    /// The summary, as JSON.
    pub summary: Value,
}

/// The evidence that a move may need.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Evidence {
    /// The approval that allowed it.
    pub approval_id: Option<String>,
    /// The eval receipt.
    pub eval_receipt_sha256: Option<String>,
    /// The conformance receipt.
    pub conformance_receipt_sha256: Option<String>,
    /// The critic's verdict.
    pub critic_verdict: Option<String>,
}

/// One stored candidate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CandidateRecord {
    /// The candidate.
    pub candidate_id: String,
    /// The mode.
    pub mode: Mode,
    /// The artifact it changes.
    pub artifact_id: String,
    /// The trust ring.
    pub trust_ring: TrustRing,
    /// Its status.
    pub status: CandidateStatus,
    /// The candidate digest.
    pub candidate_sha256: String,
    /// When it last changed.
    pub updated_at: String,
}

/// True when the candidate table allows the move.
#[must_use]
pub fn allowed(from: CandidateStatus, to: CandidateStatus) -> bool {
    use CandidateStatus::{
        Approved, AwaitingApproval, Canary, Evaluating, Promoted, Rejected, RolledBack, Shadow,
        Staged, Undecided,
    };
    matches!(
        (from, to),
        (Staged, Evaluating | Rejected)
            | (Evaluating, Shadow | Rejected | Undecided)
            | (Shadow, Canary | AwaitingApproval | Rejected | Undecided)
            | (Canary, AwaitingApproval | RolledBack | Rejected | Undecided)
            | (AwaitingApproval, Approved | Rejected | Undecided)
            | (Approved, Promoted | RolledBack)
            | (Promoted, RolledBack)
            | (Undecided, Evaluating | Rejected)
    )
}

/// Proposes a candidate, as staged.
pub fn propose(ledger: &Ledger, input: &NewCandidate) -> Result<CandidateRecord> {
    let now = ledger.now();
    let id = input
        .candidate_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("candidate"));
    ledger.write(|tx| {
        let taken: Option<String> = tx
            .query_row(
                "SELECT candidate_id FROM evolution_candidates WHERE candidate_id = ?1",
                [&id],
                |row| row.get(0),
            )
            .optional()?;
        if taken.is_some() {
            return Err(LedgerError::CommandConflict);
        }
        tx.execute(
            "INSERT INTO evolution_candidates (candidate_id, created_at, updated_at, mode, cluster_id, artifact_id,
                 organ_kind, artifact_type, trust_ring, baseline_sha256, candidate_sha256, status, summary_json)
             VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'staged', ?11)",
            params![
                id,
                now,
                text_of(&input.mode)?,
                input.cluster_id,
                input.artifact_id,
                input.organ_kind,
                input.artifact_type,
                text_of(&input.trust_ring)?,
                input.baseline_sha256,
                input.candidate_sha256,
                canonical(&input.summary)
            ],
        )?;
        blobs::refer_in(tx, "evidence", &id, [&input.summary])?;
        load(tx, &id)
    })
}

/// Moves a candidate to a new state. The table must allow the move, and the gates of the target must pass.
pub fn move_to(
    ledger: &Ledger,
    candidate_id: &str,
    to: CandidateStatus,
    evidence: &Evidence,
) -> Result<CandidateRecord> {
    let now = ledger.now();
    ledger.write(|tx| {
        let current = load(tx, candidate_id)?;
        if !allowed(current.status, to) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&current.status)?,
                to: text_of(&to)?,
            });
        }
        if matches!(to, CandidateStatus::Approved | CandidateStatus::Promoted) {
            gate_approval(tx, evidence)?;
            if evidence.eval_receipt_sha256.is_none() {
                return Err(LedgerError::ContractRule {
                    path: "/eval_receipt_sha256".into(),
                    message: "a change needs an eval receipt before it is approved".into(),
                });
            }
        }
        if to == CandidateStatus::Promoted {
            if current.trust_ring != TrustRing::Ring2a && evidence.conformance_receipt_sha256.is_none() {
                return Err(LedgerError::ContractRule {
                    path: "/conformance_receipt_sha256".into(),
                    message: "this ring needs a conformance receipt".into(),
                });
            }
            gate_economics(tx, candidate_id)?;
        }
        tx.execute(
            "UPDATE evolution_candidates SET status = ?2, updated_at = ?3, approval_id = COALESCE(?4, approval_id),
                 eval_receipt_sha256 = COALESCE(?5, eval_receipt_sha256),
                 conformance_receipt_sha256 = COALESCE(?6, conformance_receipt_sha256),
                 critic_verdict = COALESCE(?7, critic_verdict)
             WHERE candidate_id = ?1",
            params![
                candidate_id,
                text_of(&to)?,
                now,
                evidence.approval_id,
                evidence.eval_receipt_sha256,
                evidence.conformance_receipt_sha256,
                evidence.critic_verdict
            ],
        )?;
        let receipts = [&evidence.eval_receipt_sha256, &evidence.conformance_receipt_sha256];
        let receipts = receipts.into_iter().flatten().map(String::as_str);
        blobs::refer(tx, "evidence", candidate_id, receipts)?;
        load(tx, candidate_id)
    })
}

/// Reads one candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<CandidateRecord> {
    ledger.read(|connection| load_on(connection, candidate_id))
}

/// The summary that was stored with a candidate.
pub fn summary_of(ledger: &Ledger, candidate_id: &str) -> Result<Value> {
    ledger.read(|connection| {
        let text: String = connection.query_row(
            "SELECT summary_json FROM evolution_candidates WHERE candidate_id = ?1",
            [candidate_id],
            |row| row.get(0),
        )?;
        parse_stored(&text)
    })
}

/// The approval must exist and be approved by a person, and it is not consumed by a change yet.
fn gate_approval(tx: &Transaction<'_>, evidence: &Evidence) -> Result<()> {
    let approval = evidence.approval_id.as_deref().ok_or_else(|| {
        LedgerError::ApprovalRequired("a change needs a person's approval".into())
    })?;
    let status: Option<String> = tx
        .query_row(
            "SELECT status FROM pending_approvals WHERE approval_id = ?1",
            [approval],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        Some("approved") => Ok(()),
        Some(_) => Err(LedgerError::ApprovalRequired(
            "the approval is not approved".into(),
        )),
        None => Err(LedgerError::NotFound(format!("approval {approval}"))),
    }
}

/// Promotion needs proven economics: either a safety or correctness reason that exempts it, or measured
/// savings over 30 days that cover the trial cost.
fn gate_economics(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    let row: Option<(f64, Option<f64>, Option<String>)> = tx
        .query_row(
            "SELECT trial_cost_usd, measured_saving_30d_usd, exempt_reason FROM evolution_economics WHERE candidate_id = ?1",
            [candidate_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (trial_cost, measured, exempt) = row.ok_or_else(|| LedgerError::ContractRule {
        path: "/economics".into(),
        message: "promotion needs an economics record".into(),
    })?;
    if exempt.is_some() {
        return Ok(());
    }
    match measured {
        Some(saving) if saving >= trial_cost => Ok(()),
        _ => Err(LedgerError::ContractRule {
            path: "/economics".into(),
            message: "measured savings do not yet cover the trial cost".into(),
        }),
    }
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<CandidateRecord> {
    load_on(tx, id)
}

fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<CandidateRecord> {
    let row = connection
        .query_row(
            "SELECT candidate_id, mode, artifact_id, trust_ring, status, candidate_sha256, updated_at
             FROM evolution_candidates WHERE candidate_id = ?1",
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
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("candidate {id}")))?;
    Ok(CandidateRecord {
        candidate_id: row.0,
        mode: enum_of(&row.1)?,
        artifact_id: row.2,
        trust_ring: enum_of(&row.3)?,
        status: enum_of(&row.4)?,
        candidate_sha256: row.5,
        updated_at: row.6,
    })
}
