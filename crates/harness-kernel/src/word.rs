//! The word of the gate in the ledger (plan §10.4, Appendix J4). It decides who decides, so a row alone is worth nothing: the kernel puts its
//! mark beside each word that the gate has said, with the key and the function of the owner's yes, and looks for it before each step.

use crate::app::App;
use crate::errors::KernelError;
use harness_ledger::evolution::proposals::Proposal;
use harness_ledger::evolution::{gate, rollout};
use harness_ledger::{Ledger, LedgerError, Transaction};
use harness_trust::approvals::Approvals;
use serde_json::Value;

/// Writes down what the gate has said, with the mark of this kernel.
pub fn write_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    approvals: &Approvals,
    decision: &Value,
    is_last: bool,
) -> harness_ledger::Result<Proposal> {
    let proposal = gate::decide_in(ledger, tx, decision, is_last)?;
    let id = &proposal.candidate.candidate_id;
    if let Some((word, _)) = rollout::word_on(tx, id)? {
        let mark = approvals
            .mark_change(&word)
            .map_err(|error| LedgerError::Internal(error.message().to_owned()))?;
        rollout::mark_word_in(tx, id, &mark)?;
    }
    Ok(proposal)
}

/// Refuses a step that stands on a word of the gate that this kernel has not written. Where the gate has said nothing, the ledger refuses it.
pub fn check(app: &App, candidate_id: &str) -> Result<(), KernelError> {
    let Some((word, mark)) = rollout::word(&app.ledger, candidate_id)? else {
        return Ok(());
    };
    if let Some(mark) = mark
        && app.trust.approvals()?.is_marked_change(&word, &mark)?
    {
        return Ok(());
    }
    Err(KernelError::new(
        -32001,
        "ERR_APPROVAL_TAMPERED",
        "the word of the gate about this change was not written by this program",
    ))
}
