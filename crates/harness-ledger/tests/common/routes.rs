//! Runs with a decision about their model, for the tests of the routes and of what they were charged.

use super::{Home, contract, fresh_clocked, receipt, runs::key, seed_session_on};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::routes::{self, Asked, RouteRecord};
use harness_ledger::runs::{self, FinishRun, SubmitRun, TransitionRun};
use harness_ledger::{FixedClock, Ledger, LedgerError};
use harness_protocol::contracts_generated::run_generated::RunState;
use harness_protocol::decode::decode;
use serde_json::{Value, json};
use std::sync::Arc;

pub struct World {
    _home: Home,
    pub ledger: Ledger,
    pub clock: Arc<FixedClock>,
}

impl World {
    pub fn new() -> Self {
        let (home, ledger, clock) = fresh_clocked();
        seed_session_on(&ledger, "session-one");
        Self {
            _home: home,
            ledger,
            clock,
        }
    }

    /// The file of the ledger, for a test that damages it.
    pub fn file(&self) -> std::path::PathBuf {
        self._home.ledger_path()
    }

    pub fn run(&self, run: &str, parent: Option<&str>, privacy: &Value) {
        self.run_in("session-one", run, parent, privacy);
    }

    pub fn run_in(&self, session: &str, run: &str, parent: Option<&str>, privacy: &Value) {
        let mut contract = contract(run, session, "Διόρθωσε το test", &[("tests", true)]);
        contract.privacy = serde_json::from_value(privacy.clone()).unwrap();
        // The helpers of these tests change nothing, so any number of them can work at once.
        if parent.is_some() {
            contract.editable_scope.clear();
        }
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: parent.map(str::to_owned),
        };
        runs::submit(&self.ledger, request).unwrap();
    }

    pub fn record(&self, decision: &Value) -> RouteRecord {
        routes::record(&self.ledger, decision).unwrap()
    }

    /// The code and the place of the refusal. Whatever was refused is not there afterwards.
    pub fn refused(&self, decision: &Value) -> (&'static str, String) {
        let before = self.all().len();
        let error = routes::record(&self.ledger, decision).unwrap_err();
        assert_eq!(self.all().len(), before);
        let place = match &error {
            LedgerError::ContractRule { path, .. } => path.clone(),
            _ => String::new(),
        };
        (error.code(), place)
    }

    pub fn all(&self) -> Vec<RouteRecord> {
        let asked = Asked {
            limit: 100,
            ..Asked::default()
        };
        routes::list(&self.ledger, &asked).unwrap().items
    }

    pub fn charge(&self, run: &str, attempt: i64, tokens: i64, cost: Option<f64>) -> String {
        self.charge_at((run, attempt), ("local", None), tokens, cost)
    }

    pub fn charge_at(
        &self,
        (run, attempt): (&str, i64),
        (provider, model): (&str, Option<&str>),
        tokens: i64,
        cost: Option<f64>,
    ) -> String {
        let wish = Reservation {
            run_id: run.into(),
            attempt,
            provider_id: provider.into(),
            tokens_high: tokens,
            cost_usd_high: cost,
            turn: None,
            model_id: model.map(str::to_owned),
        };
        budget::reserve(&self.ledger, &wish).unwrap().entry_id
    }

    /// An attempt that has told in full what it used.
    pub fn paid(&self, run: &str, attempt: i64, tokens: i64, cost: Option<f64>) {
        let entry = self.charge(run, attempt, tokens, cost);
        budget::settle(&self.ledger, &entry, 0, Some(tokens), cost).unwrap();
    }

    /// The run has worked, and its checks run.
    pub fn work(&self, run: &str) {
        for to in [RunState::Queued, RunState::Running, RunState::Verifying] {
            let step = TransitionRun {
                run_id: run.into(),
                lease_epoch: 0,
                to,
                reason: None,
            };
            runs::transition(&self.ledger, &step).unwrap();
        }
    }

    pub fn end(&self, run: &str, state: &str, outcome: &str) {
        let used = json!({"input_uncached_tokens": 900, "input_cached_tokens": 100, "output_tokens": 50, "cost_usd": 0.02});
        self.end_with(run, state, outcome, used);
    }

    pub fn end_with(&self, run: &str, state: &str, outcome: &str, usage: Value) {
        self.work(run);
        let reason = (state != "succeeded").then_some("tests_failed");
        let mut value = receipt(run, state, reason, &[("tests", outcome)]);
        value["usage"] = usage;
        self.finish(run, &value);
    }

    /// Ends a run that is verified now with this receipt.
    pub fn finish(&self, run: &str, value: &Value) {
        let request = FinishRun {
            key: key(&format!("end-{run}")),
            lease_epoch: 0,
            receipt: decode(value).unwrap(),
        };
        runs::finish(&self.ledger, &request).unwrap();
    }
}

/// The receipt of a run whose requests were all refused, as the runtime writes it.
pub fn no_use() -> Value {
    json!({"input_uncached_tokens": 0, "input_cached_tokens": 0, "output_tokens": 0, "cost_usd": 0.0})
}

pub fn open() -> Value {
    json!({"local_only": false, "allowed_providers": ["local", "cloud"]})
}

pub fn route(id: &str, provider: &str, is_local: bool) -> Value {
    json!({"route_id": id, "provider_id": provider, "model_id": format!("model-{id}"), "model_revision": "2026-12", "local": is_local})
}

pub fn decision(run: &str, selected: &str) -> Value {
    json!({
        "run_id": run, "step": 0, "task_class": "bug_fix", "language": "mixed", "project_type": "python",
        "policy": "3b".repeat(32), "preference": "balanced",
        "eligible": [route("small", "local", true), route("large", "cloud", false)],
        "refused": [{"route_id": "far", "name": "far/model", "reasons": ["nobody has said what it costs"]}],
        "selected": selected, "reason": "το φθηνότερο που αρκεί", "shadow_choice": "large",
    })
}

pub fn with(mut decision: Value, member: &str, value: Value) -> Value {
    decision[member] = value;
    decision
}
