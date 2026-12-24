//! Candidates: a proposed change to an artifact, moving through the states of plan §10.1. Each move has an
//! explicit table, and promotion has gates: an approved decision, an eval receipt, a conformance receipt for
//! the riskier rings, and proven economics (plan §10.3 and §10.5).

use crate::blobs;
use crate::codec::{canonical, enum_of, fitting, parse_stored, text_of};
use crate::error::{LedgerError, Result};
use crate::evolution::economics;
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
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

/// One stored candidate, which is the contract `EvolutionCandidate`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CandidateRecord {
    pub candidate_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub mode: Mode,
    pub cluster_id: String,
    pub artifact_id: String,
    pub organ_kind: Option<String>,
    pub artifact_type: String,
    pub trust_ring: TrustRing,
    pub baseline_sha256: Option<String>,
    pub candidate_sha256: String,
    pub eval_receipt_sha256: Option<String>,
    pub conformance_receipt_sha256: Option<String>,
    pub critic_verdict: Option<String>,
    pub approval_id: Option<String>,
    pub bundle_path: Option<String>,
    pub status: CandidateStatus,
    pub summary: Value,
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
        (Staged, Evaluating | Rejected | Undecided)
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
    ledger.write(|tx| propose_in(ledger, tx, input))
}

/// The change of `propose`, inside a transaction that the caller holds.
pub fn propose_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    input: &NewCandidate,
) -> Result<CandidateRecord> {
    let id = input
        .candidate_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("candidate"));
    let is_taken: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM evolution_candidates WHERE candidate_id = ?1)",
        [&id],
        |row| row.get(0),
    )?;
    if is_taken {
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "INSERT INTO evolution_candidates (candidate_id, created_at, updated_at, mode, cluster_id, artifact_id,
             organ_kind, artifact_type, trust_ring, baseline_sha256, candidate_sha256, status, summary_json)
         VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'staged', ?11)",
        params![
            id,
            ledger.now(),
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
    fitting("EvolutionCandidate", load(tx, &id)?)
}

/// Moves a candidate to a new state. The table must allow the move, and the gates of the target must pass.
pub fn move_to(
    ledger: &Ledger,
    candidate_id: &str,
    to: CandidateStatus,
    evidence: &Evidence,
) -> Result<CandidateRecord> {
    ledger.write(|tx| move_to_in(ledger, tx, candidate_id, to, evidence))
}

/// The change of `move_to`, inside a transaction that the caller holds.
pub fn move_to_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    to: CandidateStatus,
    evidence: &Evidence,
) -> Result<CandidateRecord> {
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
        if current.trust_ring != TrustRing::Ring2a && evidence.conformance_receipt_sha256.is_none()
        {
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
                ledger.now(),
                evidence.approval_id,
                evidence.eval_receipt_sha256,
                evidence.conformance_receipt_sha256,
                evidence.critic_verdict
            ],
        )?;
    let receipts = [
        &evidence.eval_receipt_sha256,
        &evidence.conformance_receipt_sha256,
    ];
    let receipts = receipts.into_iter().flatten().map(String::as_str);
    blobs::refer(tx, "evidence", candidate_id, receipts)?;
    load(tx, candidate_id)
}

/// Reads one candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<CandidateRecord> {
    ledger.read(|connection| load(connection, candidate_id))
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
/// savings over 30 days that are more than the trial cost.
fn gate_economics(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    let refused = |message: &str| LedgerError::ContractRule {
        path: "/economics".into(),
        message: message.into(),
    };
    let economics = economics::get_on(tx, candidate_id)?
        .ok_or_else(|| refused("promotion needs an economics record"))?;
    if economics.exempt_reason.is_some() || economics.has_paid_back() {
        return Ok(());
    }
    Err(refused(
        "the measured savings are not more than the trial cost yet",
    ))
}

/// Reads one candidate on a connection that the caller holds.
pub(super) fn load(connection: &Connection, id: &str) -> Result<CandidateRecord> {
    let row = connection
        .query_row(
            "SELECT created_at, updated_at, mode, cluster_id, artifact_id, organ_kind, artifact_type, trust_ring,
                    baseline_sha256, candidate_sha256, eval_receipt_sha256, conformance_receipt_sha256, critic_verdict,
                    approval_id, bundle_path, status, summary_json
             FROM evolution_candidates WHERE candidate_id = ?1",
            [id],
            |row| Ok(read(row, id)),
        )
        .optional()?;
    row.unwrap_or_else(|| Err(LedgerError::NotFound(format!("candidate {id}"))))
}

fn read(row: &Row<'_>, id: &str) -> Result<CandidateRecord> {
    let text = |at: usize| row.get::<_, String>(at);
    Ok(CandidateRecord {
        candidate_id: id.to_owned(),
        created_at: row.get(0)?,
        updated_at: row.get(1)?,
        mode: enum_of(&text(2)?)?,
        cluster_id: row.get(3)?,
        artifact_id: row.get(4)?,
        organ_kind: row.get(5)?,
        artifact_type: row.get(6)?,
        trust_ring: enum_of(&text(7)?)?,
        baseline_sha256: row.get(8)?,
        candidate_sha256: row.get(9)?,
        eval_receipt_sha256: row.get(10)?,
        conformance_receipt_sha256: row.get(11)?,
        critic_verdict: row.get(12)?,
        approval_id: row.get(13)?,
        bundle_path: row.get(14)?,
        status: enum_of(&text(15)?)?,
        summary: parse_stored(&text(16)?)?,
    })
}
