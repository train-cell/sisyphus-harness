//! Candidates: a proposed change to an artifact, moving through the states of plan §10.1. Each move has an
//! explicit table, and each step towards use has gates: the newest word of the gate, a conformance receipt for the riskier rings, the
//! yes of the owner or a change that is worth its trial, and a canary that ended well (`rollout`).

use crate::blobs;
use crate::codec::{canonical, enum_of, fitting, parse_stored, text_of, written};
use crate::error::{LedgerError, Result};
use crate::evolution::rollout::{self, DecidedBy};
use crate::evolution::{brake, canary, look};
use crate::journal;
use crate::ledger::Ledger;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The code of a refusal that is over in a moment: the files of the change are switched right now.
pub const SWITCH_UNDER_WAY: &str = "ERR_SWITCH_UNDER_WAY";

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

impl CandidateRecord {
    /// Whether it is what a person has taught (`brake::is_lesson`).
    #[must_use]
    pub fn is_lesson(&self) -> bool {
        brake::is_lesson(&self.cluster_id, &self.artifact_type, Some(self.trust_ring))
    }
}

/// What the columns of a candidate say. They read also when a text in the row, or a record beside it, is damaged, so the end of a change
/// needs nothing else: nobody has to keep a harmful one because of a damaged row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Columns {
    pub candidate_id: String,
    pub artifact_id: String,
    pub cluster_id: String,
    pub artifact_type: String,
    /// `None` when the ring does not read. Then it is no lesson, and its end counts.
    pub trust_ring: Option<TrustRing>,
    pub status: CandidateStatus,
    pub reason: Option<String>,
}

impl Columns {
    /// Whether it is what a person has taught (`brake::is_lesson`).
    #[must_use]
    pub fn is_lesson(&self) -> bool {
        brake::is_lesson(&self.cluster_id, &self.artifact_type, self.trust_ring)
    }
}

/// The columns of a candidate, or `None` when there is no row. Only its state has to read. A part whose name does not is known by the switch
/// that brought it.
pub fn columns_on(connection: &Connection, id: &str) -> Result<Option<Columns>> {
    connection
        .query_row(
            "SELECT status, artifact_id, cluster_id, artifact_type, reason, trust_ring,
                    (SELECT j.artifact_id FROM promotion_journal j WHERE j.candidate_id = c.candidate_id ORDER BY j.rowid DESC LIMIT 1)
             FROM evolution_candidates c WHERE candidate_id = ?1",
            [id],
            |row| Ok(read_columns(row, id)),
        )
        .optional()?
        .transpose()
}

fn read_columns(row: &Row<'_>, id: &str) -> Result<Columns> {
    let name = |at: usize| Ok::<_, LedgerError>(written(row, at)?.unwrap_or_default());
    Ok(Columns {
        candidate_id: id.to_owned(),
        artifact_id: written(row, 1)?.map_or_else(|| name(6), Ok)?,
        cluster_id: name(2)?,
        artifact_type: name(3)?,
        trust_ring: written(row, 5)?.and_then(|ring| enum_of(&ring).ok()),
        status: enum_of(&row.get::<_, String>(0)?)?,
        reason: written(row, 4)?,
    })
}

/// The same for a candidate that has to be there.
pub(super) fn must_have(connection: &Connection, id: &str) -> Result<Columns> {
    columns_on(connection, id)?.ok_or_else(|| missing(id))
}

fn missing(id: &str) -> LedgerError {
    LedgerError::NotFound(format!("candidate {id}"))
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
        // Only a lesson of a person goes from here to its owner.
        (Staged, Evaluating | AwaitingApproval | Rejected | Undecided)
            | (Evaluating, Shadow | AwaitingApproval | Rejected | Undecided)
            | (AwaitingApproval, Approved | Rejected | Undecided)
            // And only a lesson goes from here into use at once.
            | (Approved, Shadow | Promoted | RolledBack | Rejected | Undecided)
            | (Shadow, Canary | RolledBack | Rejected | Undecided)
            | (Canary, Promoted | RolledBack | Rejected | Undecided)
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
    check_step(tx, candidate_id, to)?;
    check_no_switch(ledger, tx, candidate_id)?;
    write_move(ledger, tx, candidate_id, to, evidence)?;
    load(tx, candidate_id)
}

/// Whether the candidate may take this step now. It changes nothing.
pub(super) fn check_step(
    connection: &Connection,
    candidate_id: &str,
    to: CandidateStatus,
) -> Result<CandidateRecord> {
    let current = load(connection, candidate_id)?;
    check_move(current.status, to)?;
    check_gates(connection, &current, to)?;
    Ok(current)
}

/// Ends a candidate, also one in whose row something does not read. Its state decides as always.
pub(super) fn end_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    to: CandidateStatus,
) -> Result<Columns> {
    let before = must_have(tx, candidate_id)?;
    check_move(before.status, to)?;
    check_no_switch(ledger, tx, candidate_id)?;
    write_move(ledger, tx, candidate_id, to, &Evidence::default())?;
    Ok(before)
}

/// Which question had the answer to this change, a yes or a no.
pub fn keep_approval_in(tx: &Transaction<'_>, candidate_id: &str, approval_id: &str) -> Result<()> {
    tx.execute(
        "UPDATE evolution_candidates SET approval_id = ?2 WHERE candidate_id = ?1",
        [candidate_id, approval_id],
    )?;
    Ok(())
}

/// Follows what has happened already: the live version is another one now. The gates were asked before, and only the state can refuse it: a
/// change that has ended meanwhile does not come into use, and the store puts its switch back.
pub(super) fn settle_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    current: &Columns,
    to: CandidateStatus,
) -> Result<()> {
    check_move(current.status, to)?;
    write_move(ledger, tx, &current.candidate_id, to, &Evidence::default())
}

fn check_move(from: CandidateStatus, to: CandidateStatus) -> Result<()> {
    if allowed(from, to) {
        return Ok(());
    }
    Err(LedgerError::InvalidTransition {
        from: text_of(&from)?,
        to: text_of(&to)?,
    })
}

/// While this program switches the files of its part, nobody moves a candidate: the switch would bring it into use against a no. A switch that
/// was cut off stands in nobody's way: whoever ends the change then ends its switch too.
fn check_no_switch(ledger: &Ledger, connection: &Connection, candidate_id: &str) -> Result<()> {
    if !journal::is_under_way(ledger, connection, candidate_id)? {
        return Ok(());
    }
    Err(LedgerError::Refused {
        code: SWITCH_UNDER_WAY,
        rpc: -32004,
        message: "the files of this change are being switched now; ask again".into(),
    })
}

fn write_move(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    to: CandidateStatus,
    evidence: &Evidence,
) -> Result<()> {
    tx.execute(
        "UPDATE evolution_candidates SET status = ?2, updated_at = ?3,
             eval_receipt_sha256 = COALESCE(?4, eval_receipt_sha256),
             conformance_receipt_sha256 = COALESCE(?5, conformance_receipt_sha256),
             critic_verdict = COALESCE(?6, critic_verdict)
         WHERE candidate_id = ?1",
        params![
            candidate_id,
            text_of(&to)?,
            ledger.now(),
            evidence.eval_receipt_sha256,
            evidence.conformance_receipt_sha256,
            evidence.critic_verdict
        ],
    )?;
    // From here on nobody gets it any more, or again. The accounts count what came before this place, whatever the clock says.
    let is_in_use = matches!(to, CandidateStatus::Canary | CandidateStatus::Promoted);
    tx.execute(
        "UPDATE rollouts SET ended_through = CASE WHEN ?2 THEN NULL ELSE coalesce(ended_through, ?3) END
         WHERE candidate_id = ?1 AND canary_at IS NOT NULL",
        params![candidate_id, is_in_use, look::newest_event(tx)?],
    )?;
    let receipts = [
        &evidence.eval_receipt_sha256,
        &evidence.conformance_receipt_sha256,
    ];
    let receipts = receipts.into_iter().flatten().map(String::as_str);
    blobs::refer(tx, "evidence", candidate_id, receipts)
}

/// Reads one candidate.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<CandidateRecord> {
    ledger.read(|connection| load(connection, candidate_id))
}

/// Everything that a step towards use stands on, looked at again at each of them. A step away from it needs nothing.
fn check_gates(
    connection: &Connection,
    current: &CandidateRecord,
    to: CandidateStatus,
) -> Result<()> {
    use CandidateStatus::{Approved, AwaitingApproval, Canary, Promoted, Shadow};
    if !matches!(to, AwaitingApproval | Approved | Shadow | Canary | Promoted) {
        return Ok(());
    }
    let is_lesson = current.is_lesson();
    let is_short = matches!(
        (current.status, to),
        (CandidateStatus::Staged, AwaitingApproval) | (Approved, Promoted)
    );
    if is_short && !is_lesson {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&current.status)?,
            to: text_of(&to)?,
        });
    }
    let way = rollout::load_on(connection, &current.candidate_id)?;
    if !is_lesson {
        let accepted = rollout::accepted_on(connection, current)?;
        if accepted.is_none() || accepted != way.decision_sha256 {
            return Err(LedgerError::ApprovalRequired(
                "the gate has not accepted this version, or has said something new since".into(),
            ));
        }
        if current.trust_ring != TrustRing::Ring2a && current.conformance_receipt_sha256.is_none() {
            return Err(LedgerError::ContractRule {
                path: "/conformance_receipt_sha256".into(),
                message: "this ring needs a conformance receipt".into(),
            });
        }
    }
    // Who decides stands in the word of the gate. A row that says less than that word does not count.
    let is_automatic = way.decided_by == DecidedBy::Automatic
        && !is_lesson
        && rollout::who_decides(connection, current)? == DecidedBy::Automatic;
    if to != AwaitingApproval && !is_automatic && way.approved_at.is_none() {
        return Err(LedgerError::ApprovalRequired(
            "a change needs the approval of the owner".into(),
        ));
    }
    let has_ended_well = way
        .look
        .is_some_and(|look| look.verdict == canary::Verdict::Keep);
    if to == Promoted && !is_lesson && !has_ended_well {
        return Err(LedgerError::ApprovalRequired(
            "the canary of this change has not ended well".into(),
        ));
    }
    Ok(())
}

/// Reads one candidate on a connection that the caller holds.
pub fn load(connection: &Connection, id: &str) -> Result<CandidateRecord> {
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
    row.unwrap_or_else(|| Err(missing(id)))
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
