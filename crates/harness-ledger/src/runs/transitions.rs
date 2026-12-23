//! The table of run states (plan H1, decision 0002). A change that the table does not allow gives
//! `ERR_INVALID_TRANSITION`. A terminal state is final.

use RunState::{
    Accepted, BudgetExhausted, Cancelled, Failed, Paused, Queued, Reconciling, Running, Succeeded,
    Verifying, WaitingApproval, WaitingInput,
};
use harness_protocol::contracts_generated::run_generated::RunState;

/// Every state, in the order of the schema.
pub const ALL_STATES: [RunState; 12] = [
    Accepted,
    Queued,
    Running,
    Verifying,
    WaitingInput,
    WaitingApproval,
    Paused,
    Reconciling,
    Succeeded,
    Failed,
    Cancelled,
    BudgetExhausted,
];

/// True for the four states that end a run. Their receipt is written once.
#[must_use]
pub const fn is_terminal(state: RunState) -> bool {
    matches!(state, Succeeded | Failed | Cancelled | BudgetExhausted)
}

/// True when the table allows the change from `from` to `to`.
#[must_use]
pub fn allowed(from: RunState, to: RunState) -> bool {
    if is_terminal(from) {
        return false;
    }
    // Any run that is not finished may enter reconciliation, for example after a lost effect.
    if to == Reconciling {
        return true;
    }
    matches!(
        (from, to),
        (Accepted, Queued | Running | Failed | Cancelled)
            | (
                Queued,
                Running | Paused | Failed | Cancelled | BudgetExhausted
            )
            | (
                Running,
                Verifying
                    | WaitingInput
                    | WaitingApproval
                    | Paused
                    | Failed
                    | Cancelled
                    | BudgetExhausted
            )
            | (
                Verifying,
                Succeeded
                    | Running
                    | WaitingInput
                    | WaitingApproval
                    | Failed
                    | Cancelled
                    | BudgetExhausted
            )
            | (
                WaitingInput | WaitingApproval | Paused,
                Queued | Running | Failed | Cancelled
            )
            | (
                Reconciling,
                Queued | Running | Verifying | Failed | Cancelled | BudgetExhausted
            )
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn state() -> impl Strategy<Value = RunState> {
        (0..ALL_STATES.len()).prop_map(|index| ALL_STATES[index])
    }

    #[test]
    fn exactly_four_states_are_terminal() {
        let terminal: Vec<RunState> = ALL_STATES.into_iter().filter(|s| is_terminal(*s)).collect();
        assert_eq!(
            terminal,
            vec![Succeeded, Failed, Cancelled, BudgetExhausted]
        );
    }

    #[test]
    fn the_happy_path_is_allowed_in_order() {
        let path = [Accepted, Queued, Running, Verifying, Succeeded];
        for pair in path.windows(2) {
            assert!(allowed(pair[0], pair[1]), "{:?} -> {:?}", pair[0], pair[1]);
        }
    }

    #[test]
    fn success_comes_only_from_verifying() {
        for from in ALL_STATES {
            assert_eq!(allowed(from, Succeeded), from == Verifying, "from {from:?}");
        }
    }

    #[test]
    fn a_waiting_run_can_be_resumed_and_a_terminal_run_cannot_move() {
        assert!(allowed(WaitingApproval, Queued));
        assert!(allowed(Reconciling, Running));
        for from in [Succeeded, Failed, Cancelled, BudgetExhausted] {
            for to in ALL_STATES {
                assert!(!allowed(from, to), "{from:?} must not move to {to:?}");
            }
        }
    }

    #[test]
    fn nothing_moves_back_to_accepted() {
        for from in ALL_STATES {
            assert!(!allowed(from, Accepted));
        }
    }

    proptest! {
        #[test]
        fn terminal_states_never_move_and_reconciling_is_always_reachable(from in state(), to in state()) {
            if is_terminal(from) {
                prop_assert!(!allowed(from, to));
            }
            if !is_terminal(from) && to == Reconciling {
                prop_assert!(allowed(from, to));
            }
        }
    }
}
