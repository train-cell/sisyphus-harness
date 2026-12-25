//! Property checks for the transition tables of effects, candidates and the promotion journal: no move out of a
//! final state, no move to the same state, and nothing returns to a state it left.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_ledger::effects;
use harness_ledger::evolution::candidates::{self, CandidateStatus};
use harness_ledger::journal::{self, JournalState};
use harness_protocol::contracts_generated::run_generated::EffectState;
use proptest::prelude::*;

const EFFECT_STATES: [EffectState; 5] = [
    EffectState::Prepared,
    EffectState::Dispatched,
    EffectState::Confirmed,
    EffectState::Unknown,
    EffectState::Reconciled,
];

const CANDIDATE_STATES: [CandidateStatus; 10] = [
    CandidateStatus::Staged,
    CandidateStatus::Evaluating,
    CandidateStatus::Shadow,
    CandidateStatus::Canary,
    CandidateStatus::AwaitingApproval,
    CandidateStatus::Approved,
    CandidateStatus::Promoted,
    CandidateStatus::Rejected,
    CandidateStatus::RolledBack,
    CandidateStatus::Undecided,
];

const JOURNAL_STATES: [JournalState; 5] = [
    JournalState::Prepared,
    JournalState::Switched,
    JournalState::Finalized,
    JournalState::Reverted,
    JournalState::NeedsReview,
];

fn pick<T: Copy + std::fmt::Debug>(states: &'static [T]) -> impl Strategy<Value = T> {
    (0..states.len()).prop_map(move |index| states[index])
}

proptest! {
    #[test]
    fn an_effect_never_moves_to_itself_or_out_of_a_final_state(from in pick(&EFFECT_STATES), to in pick(&EFFECT_STATES)) {
        prop_assert!(!effects::allowed(from, to) || from != to);
        if matches!(from, EffectState::Confirmed | EffectState::Reconciled) {
            prop_assert!(!effects::allowed(from, to), "{from:?} is final");
        }
    }

    #[test]
    fn a_candidate_never_returns_to_staged_or_moves_out_of_a_final_state(
        from in pick(&CANDIDATE_STATES),
        to in pick(&CANDIDATE_STATES),
    ) {
        prop_assert!(!candidates::allowed(from, to) || from != to);
        prop_assert!(!candidates::allowed(from, CandidateStatus::Staged), "{from:?} -> staged");
        if matches!(from, CandidateStatus::Rejected | CandidateStatus::RolledBack) {
            prop_assert!(!candidates::allowed(from, to), "{from:?} is final");
        }
    }

    #[test]
    fn a_journal_row_never_moves_out_of_a_settled_state_or_back_to_prepared(
        from in pick(&JOURNAL_STATES),
        to in pick(&JOURNAL_STATES),
    ) {
        // A row that still needs a review is looked at again at every start, and stays what it is.
        prop_assert!(!journal::allowed(from, to) || from != to || from == JournalState::NeedsReview);
        prop_assert!(!journal::allowed(from, JournalState::Prepared), "nothing returns to prepared");
        if matches!(from, JournalState::Finalized | JournalState::Reverted) {
            prop_assert!(!journal::allowed(from, to), "{from:?} is settled");
        }
    }
}
