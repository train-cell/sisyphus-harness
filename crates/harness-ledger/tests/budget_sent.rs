//! One reservation pays for one request, and only for the one that it was made for (plan §8.5 and H8, chunk M2.2).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, contract, fresh_clocked, runs::key, seed_session_on};
use harness_ledger::budget::{self, AtMost, Reservation, Sending, is_unsent, use_once};
use harness_ledger::runs::{self, SubmitRun};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::BudgetEntryKind;

const RUN: &str = "run-one";

fn world() -> (Home, Ledger) {
    let (home, ledger, _clock) = fresh_clocked();
    seed_session_on(&ledger, "session-one");
    for run in [RUN, "run-two"] {
        let mut contract = contract(run, "session-one", "Διόρθωσε", &[("tests", true)]);
        contract.caps.max_tokens = None;
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: None,
        };
        runs::submit(&ledger, request).unwrap();
    }
    (home, ledger)
}

fn reserved(ledger: &Ledger, run: &str, attempt: i64, model: Option<&str>) -> String {
    let wish = Reservation {
        run_id: run.into(),
        attempt,
        provider_id: "cloud".into(),
        tokens_high: 10,
        cost_usd_high: Some(0.5),
        turn: None,
        model_id: model.map(str::to_owned),
    };
    budget::reserve(ledger, &wish).unwrap().entry_id
}

fn sending(entry_id: &str) -> Sending<'_> {
    Sending {
        entry_id,
        run_id: RUN,
        lease_epoch: 0,
        provider_id: "cloud",
        model_id: Some("big"),
    }
}

fn code<T: std::fmt::Debug>(result: Result<T, LedgerError>) -> &'static str {
    result.unwrap_err().code()
}

#[test]
fn a_reservation_is_used_once_and_says_what_it_allows() {
    let (_home, ledger) = world();
    let entry = reserved(&ledger, RUN, 1, Some("big"));
    // To ask whether it is open uses nothing up.
    assert!(is_unsent(&ledger, &sending(&entry)).unwrap());
    let used = use_once(&ledger, &sending(&entry)).unwrap();
    assert!(!is_unsent(&ledger, &sending(&entry)).unwrap());
    assert_eq!((used.tokens, used.cost_usd), (10, Some(0.5)));
    assert_eq!(used.model_id.as_deref(), Some("big"));
    assert_eq!(
        code(use_once(&ledger, &sending(&entry))),
        "ERR_NOT_RESERVED"
    );
    // It is counted and settled as before.
    let settled = budget::settle(&ledger, &entry, 0, Some(4), Some(0.1)).unwrap();
    assert_eq!(settled.kind, BudgetEntryKind::Settled);
    assert_eq!(
        code(use_once(&ledger, &sending(&entry))),
        "ERR_NOT_RESERVED"
    );
}

#[test]
fn a_reservation_for_something_else_is_refused_and_not_used_up() {
    let (_home, ledger) = world();
    let entry = reserved(&ledger, RUN, 1, Some("big"));
    let foreign = reserved(&ledger, "run-two", 1, Some("big"));
    let nameless = reserved(&ledger, RUN, 2, None);
    for (wrong, code_of_it) in [
        (sending(&foreign), "ERR_NOT_RESERVED"),
        (sending("nobody-has-it"), "ERR_NOT_RESERVED"),
        (sending(&nameless), "ERR_NOT_RESERVED"),
        (
            Sending {
                provider_id: "other",
                ..sending(&entry)
            },
            "ERR_NOT_RESERVED",
        ),
        (
            Sending {
                model_id: Some("huge"),
                ..sending(&entry)
            },
            "ERR_NOT_RESERVED",
        ),
        (
            Sending {
                lease_epoch: 1,
                ..sending(&entry)
            },
            "ERR_STALE_LEASE",
        ),
    ] {
        assert_eq!(code(use_once(&ledger, &wrong)), code_of_it, "{wrong:?}");
        // The lease is compared by whoever takes the call, and the rest is asked here too.
        let is_open = is_unsent(&ledger, &wrong).unwrap();
        assert_eq!(is_open, code_of_it == "ERR_STALE_LEASE", "{wrong:?}");
    }
    assert!(use_once(&ledger, &sending(&entry)).is_ok());
    // A list of models asks no model.
    let list = Sending {
        model_id: None,
        ..sending(&nameless)
    };
    assert!(use_once(&ledger, &list).is_ok());
}

#[test]
fn a_reservation_of_the_worker_before_pays_for_nothing() {
    let (_home, ledger) = world();
    let entry = reserved(&ledger, RUN, 1, Some("big"));
    runs::take_over(&ledger, &key("take"), RUN, |_| true).unwrap();
    let next = Sending {
        lease_epoch: 1,
        ..sending(&entry)
    };
    assert_eq!(code(use_once(&ledger, &next)), "ERR_NOT_RESERVED");
}

/// The kernel may begin anew while an answer comes. Its worker goes on, and what it knows about the request still counts.
#[test]
fn a_charge_that_a_start_has_made_uncertain_can_still_be_made_smaller() {
    let (_home, ledger) = world();
    let entry = reserved(&ledger, RUN, 1, Some("big"));
    let end = |tokens, cost| {
        let at_most = AtMost {
            tokens: Some(tokens),
            cost_usd: Some(cost),
        };
        budget::mark_uncertain(&ledger, &entry, 0, at_most).unwrap()
    };
    assert_eq!(end(8, 0.4).kind, BudgetEntryKind::Uncertain);
    let again = end(6, 0.45);
    assert_eq!((again.tokens, again.cost_usd), (6, Some(0.4)));
    assert_eq!(again.kind, BudgetEntryKind::Uncertain);
    assert_eq!(
        code(budget::refund(&ledger, &entry, 0)),
        "ERR_INVALID_TRANSITION",
        "nobody can say any more that it was not made"
    );
}

#[test]
fn a_model_is_named_as_in_every_other_record() {
    let (_home, ledger) = world();
    let wish = Reservation {
        run_id: RUN.into(),
        attempt: 1,
        provider_id: "cloud".into(),
        tokens_high: 10,
        cost_usd_high: Some(0.5),
        turn: None,
        model_id: Some("a\u{0}b".into()),
    };
    assert_eq!(code(budget::reserve(&ledger, &wish)), "ERR_SCHEMA_PATTERN");
    assert_eq!(budget::totals_for_tree(&ledger, RUN).unwrap().tokens(), 0);
}
