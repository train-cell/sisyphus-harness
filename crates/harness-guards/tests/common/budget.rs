//! A call that asks for budget, and what it hears.

use super::ledger::World;
use harness_guards::budget::{self, Wish};
use harness_guards::limits::{Cap, Limits};
use harness_ledger::LedgerError;
use harness_ledger::budget::{BudgetEntry, Reservation};

pub fn wish(run: &str, attempt: i64, tokens: i64, cost: Option<f64>) -> Wish {
    Wish {
        call: Reservation {
            run_id: run.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: tokens,
            cost_usd_high: cost,
            turn: None,
            model_id: None,
        },
        lease_epoch: 0,
    }
}

pub fn day(max_tokens: Option<i64>, max_cost_usd: Option<f64>) -> Limits {
    Limits {
        day: Cap {
            max_tokens,
            max_cost_usd,
        },
        ..Limits::default()
    }
}

/// Asks first and reserves then. Both must say the same.
pub fn reserve(world: &World, limits: &Limits, wish: &Wish) -> Result<BudgetEntry, LedgerError> {
    let asked = budget::check(&world.ledger, limits, wish).map(|_| ());
    let done = world
        .ledger
        .write(|tx| budget::reserve_in(&world.ledger, tx, limits, wish, || Ok(())));
    assert_eq!(asked, done.clone().map(|_| ()));
    done
}

pub fn code(result: Result<BudgetEntry, LedgerError>) -> &'static str {
    result.map_or_else(|error| error.code(), |_| "ok")
}
