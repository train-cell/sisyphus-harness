//! The owner answers a change of the harness like every other question, also from a device that acts for them (plan §13 function 3, Appendix B,
//! decision D67). The kernel seals into the question what is decided: the change, the version it starts from, and the word of the gate with
//! its checks. Whoever asks gives the name of the change and nothing else. The answer is written in one step with what it does to the change,
//! and a yes counts only when everything is still as the question says.

use crate::app::App;
use crate::errors::{KernelError, short};
use crate::rollout::{Way, wrong_step};
use crate::trust::{OWNER, call, system};
use harness_ledger::evolution::candidates::{self, CandidateStatus as Status};
use harness_ledger::evolution::{gate as kept, proposals, rollout};
use harness_ledger::runs::HOME_PROJECT;
use harness_ledger::sealed_approvals::{self, Row};
use harness_ledger::{Ledger, LedgerError, Space, runs};
use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalKind, ApprovalRecord, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, PrincipalKind, SemVer, Sha256};
use harness_trust::approvals::{
    Action, Answered, Approvals, CHANGE, Decider, Effect, Question, Sealed,
};
use harness_trust::permission::Ring;
use serde::{Deserialize, Serialize};
use serde_json::{Map, json};
use std::time::Duration;

/// A question about a change waits a day. Then it is asked anew, with the world as it is then.
const LIFE: Duration = Duration::from_secs(24 * 3600);
/// What the record keeps when the owner says no without a reason. The command line writes the same word.
const NO_REASON: &str = "OWNER_NO";

/// What the answer does to the change, for the store that writes both.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Does {
    /// The moment of the yes and the mark of this kernel over it.
    Approve {
        candidate_id: String,
        at: String,
        mark: String,
    },
    Reject {
        candidate_id: String,
    },
}

/// The change that a question is about. The seal over the question covers it.
#[must_use]
pub fn change_of(record: &ApprovalRecord) -> Option<&str> {
    let is_one = record.scopes.iter().any(|scope| scope.0 == CHANGE);
    is_one.then(|| record.payload.get("change")?["candidate_id"].as_str())?
}

/// Whether the change of a question still waits for its owner. One that nobody can read waits for nobody.
#[must_use]
pub fn still_waits(ledger: &Ledger, candidate_id: &str) -> bool {
    candidates::get(ledger, candidate_id).is_ok_and(|one| one.status == Status::AwaitingApproval)
}

/// The change as the owner is asked about it. The kernel builds it again when the answer comes, and every difference is a drift.
pub fn action_of(app: &App, way: &Way<'_>) -> Result<Action, KernelError> {
    way.check_question()?;
    let ledger = &app.ledger;
    let candidate = way.candidate();
    let id = &candidate.candidate_id;
    let said = kept::latest(ledger, id)?;
    let gate = said.map(|said| {
        json!({
            "decision_sha256": way.decision_sha256(),
            "decides": said["decides"],
            "checks": said["checks"],
            "policy_sha256": said["policy_sha256"],
        })
    });
    let mut payload = Map::new();
    payload.insert(
        "change".into(),
        json!({
            "candidate_id": id,
            "artifact_id": candidate.artifact_id,
            "artifact_type": candidate.artifact_type,
            "mode": candidate.mode,
            "trust_ring": candidate.trust_ring,
            "baseline_sha256": candidate.baseline_sha256,
            "candidate_sha256": candidate.candidate_sha256,
            "is_lesson": candidate.is_lesson(),
        }),
    );
    payload.insert("gate".into(), json!(gate));
    payload.insert("critic".into(), json!(candidate.critic_verdict));
    // Every question belongs to a session. This one belongs to the session in which the change was made.
    let made_in = ledger.read(|connection| proposals::run_of(connection, id))?;
    let run = runs::get(ledger, &made_in)?;
    let ring = serde_json::to_value(candidate.trust_ring).unwrap_or_default();
    Ok(Action {
        session_id: Id(run.session_id),
        // The harness belongs to no project, so whoever speaks for one project is not asked about it.
        project_id: Id(HOME_PROJECT.into()),
        run_id: None,
        kind: ApprovalKind::WorktreeMerge,
        // No review by a model answers it, whatever its ring.
        ring: Some(Ring::Ring2b),
        summary: format!(
            "Change of the harness: {} ({}, {})",
            candidate.artifact_id,
            candidate.artifact_type,
            ring.as_str().unwrap_or_default()
        ),
        payload,
        principal: Id(OWNER.into()),
        grant_id: None,
        target: candidate.artifact_id.clone(),
        scopes: vec![ApprovalScope(CHANGE.into())],
        policy_version: SemVer(env!("CARGO_PKG_VERSION").into()),
        base_revision: candidate.baseline_sha256.clone(),
        eval_receipt_sha256: candidate.eval_receipt_sha256.clone().map(Sha256),
        critic_receipt_sha256: None,
        issuer: system(),
    })
}

/// A right that the live version does not have is given at the computer only, whoever has the phone of the owner. It is measured here, from the
/// files of both versions: what a row, the gate or the summary for a person says about it does not count. `action_of` has looked whether the
/// version that it starts from is the live one.
fn check_rights(app: &App, way: &Way<'_>) -> Result<(), KernelError> {
    let candidate = way.candidate();
    let change = app.store.artifacts.change(
        &candidate.artifact_id,
        candidate.baseline_sha256.as_deref(),
        &candidate.candidate_sha256,
    )?;
    if change.asks_for.is_empty() {
        return Ok(());
    }
    // What somebody has stored as a secret is not said, wherever it stands.
    let asks_for = app.trust.redactor()?.text(&change.asks_for.join(", "));
    Err(KernelError::new(
        -32005,
        "ERR_ASKS_FOR_RIGHTS",
        short(&format!(
            "a change with new rights is decided at the computer only, and this one asks for {asks_for}"
        )),
    ))
}

/// The question about a change that waits for the owner. While it is open and still says what is so, it is asked only once. The caller holds
/// `App::store_acts`.
pub fn ask(app: &App, candidate_id: &str) -> Result<Question, KernelError> {
    let way = Way::of(app, candidate_id)?;
    let action = action_of(app, &way)?;
    check_rights(app, &way)?;
    let approvals = app.trust.approvals()?;
    let now_ms = app.ledger.now_ms();
    let acting = call(|| approvals.owner_devices())?;
    let mut asked = None;
    for open in call(|| approvals.pending(now_ms))?.questions {
        if change_of(&open.record) != Some(candidate_id) {
            continue;
        }
        let names_all = |device: &Id| open.record.owner_devices().contains(device);
        // A device that got its mark since then is named by a new question, and nobody adds it to the old one.
        if asked.is_none() && action.is_what_was_asked(&open.record) && acting.iter().all(names_all)
        {
            asked = Some(open);
        } else {
            call(|| approvals.close(&open.record.approval_id))?;
        }
    }
    match asked {
        Some(open) => Ok(open),
        None => call(|| approvals.create(&action, now_ms, LIFE)),
    }
}

/// The answer to such a question, with what it does. The caller holds `App::store_acts`.
pub fn decide(
    app: &App,
    approvals: &Approvals,
    decider: &Decider,
    decision: &ApprovalDecision,
) -> Result<Sealed, KernelError> {
    let now_ms = app.ledger.now_ms();
    let answered = call(|| approvals.check_answer(decider, decision, now_ms))?;
    let is_here = decider.principal.kind == PrincipalKind::Owner;
    let done = settle(app, approvals, answered, is_here, now_ms);
    if let Err(error) = &done
        && is_old(error)
    {
        // It asks about something that is not so any more, so nobody is asked it once more.
        call(|| approvals.close(&decision.approval_id))?;
    }
    done
}

fn is_old(error: &KernelError) -> bool {
    matches!(
        error.code,
        "ERR_STALE_BASE" | "ERR_APPROVAL_DRIFT" | "ERR_INVALID_TRANSITION"
    )
}

fn settle(
    app: &App,
    approvals: &Approvals,
    answered: Answered,
    is_here: bool,
    now_ms: i64,
) -> Result<Sealed, KernelError> {
    let candidate_id = change_of(answered.question())
        .ok_or_else(KernelError::internal)?
        .to_owned();
    let (now, does) = if answered.is_yes() {
        let way = Way::of(app, &candidate_id)?;
        let now = action_of(app, &way)?;
        // A change that is another one by now is refused below, as one that has moved.
        if !is_here && now.is_what_was_asked(answered.question()) {
            check_rights(app, &way)?;
        }
        let (at, mark) = way.mark_yes()?;
        let does = Does::Approve {
            candidate_id,
            at,
            mark,
        };
        (Some(now), does)
    } else {
        (None, Does::Reject { candidate_id })
    };
    let effect = Effect {
        command_id: answered.question().approval_id.clone(),
        kind: CHANGE.into(),
        value: serde_json::to_value(&does).map_err(|_| KernelError::internal())?,
    };
    call(|| approvals.decide_change(answered, now.as_ref(), &effect, now_ms))
}

/// Writes the answer and what it does to the change, in one transaction. A no works on a full disk too.
pub fn write(
    ledger: &Ledger,
    from: &Row,
    to: &Row,
    effect: &Effect,
) -> harness_ledger::Result<bool> {
    let does: Does = serde_json::from_value(effect.value.clone())
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    let approval_id = &to.record.approval_id.0;
    match does {
        Does::Approve {
            candidate_id: id,
            at,
            mark,
        } => sealed_approvals::swap_with(ledger, Space::Normal, from, to, |tx| {
            rollout::approve_in(ledger, tx, &id, &at, &mark)?;
            candidates::keep_approval_in(tx, &id, approval_id)
        }),
        Does::Reject { candidate_id: id } => {
            sealed_approvals::swap_with(ledger, Space::Reserve, from, to, |tx| {
                reject_waiting_in(ledger, tx, &id, NO_REASON)?;
                candidates::keep_approval_in(tx, &id, approval_id)
            })
        }
    }
}

/// The no of the owner to a change that waits for them, from a device or in the answer to its question. It needs a change that reads no more
/// than its state.
pub fn reject_waiting_in(
    ledger: &Ledger,
    tx: &harness_ledger::Transaction<'_>,
    candidate_id: &str,
    reason: &str,
) -> harness_ledger::Result<proposals::Ended> {
    let found = candidates::columns_on(tx, candidate_id)?
        .ok_or_else(|| LedgerError::NotFound(format!("candidate {candidate_id}")))?;
    if found.status != Status::AwaitingApproval {
        return Err(wrong_step(found.status, "rejected"));
    }
    proposals::reject_in(ledger, tx, candidate_id, reason, true)
}
