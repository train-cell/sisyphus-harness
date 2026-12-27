//! What requests to a model without a tokenizer file really have in tokens (plan H3, H6). When a request leaves, the plain guess weighs it.
//! When its reservation is settled and its provider has reported the whole input, the two numbers become one row of the ledger. What follows
//! from the rows is worked out when somebody asks, and is remembered here until a new row comes.
//!
//! Nothing here can stop a request or a settlement. Whatever goes wrong costs one row.

use crate::app::App;
use crate::provider::Flight;
use harness_ledger::token_pairs::{self, Kept, ModelOf, Setup, TokenPair, Told};
use harness_ledger::{Ledger, LedgerError, Transaction};
use harness_tokenizer::count::NO_TOKENIZER;
use harness_tokenizer::growth::{
    Learned, Pair, Shortened, WORTH_DAYS, Worth, learn, weigh_body, worth,
};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

/// Requests whose settlement has not come. A worker that dies leaves its last one here, so the oldest go.
const MOST_WAITING: usize = 256;
/// So many runs are remembered at once. What is forgotten is read again from the beginning of the run.
const MOST_RUNS: usize = 64;
/// So many models are remembered. A person has a handful, and what is forgotten is worked out again.
const MOST_MODELS: usize = 64;
/// The switch without which nobody counts with what was learned. It is off until a person or a measurement switches it on.
pub const CALIBRATED: &str = "tokenizer.calibrated";

/// Who knows whether the provider has refused a request because it was too long.
#[derive(Debug)]
pub enum Answer {
    /// The kernel has carried the request, and reads the answer itself. The answer lives as long as the request is remembered, and a worker
    /// that never settles does not make it longer.
    Carried(Weak<Flight>),
    /// The run has asked a server on this computer without the kernel, and says it.
    Told { was_too_long: bool },
}

impl Answer {
    fn was_too_long(&self) -> bool {
        match self {
            Self::Carried(flight) => flight.upgrade().is_some_and(|flight| flight.was_too_long()),
            Self::Told { was_too_long } => *was_too_long,
        }
    }
}

/// A request that has left: what it was guessed to have, and the model that it went to.
#[derive(Debug)]
struct Sent {
    run_id: String,
    entry_id: String,
    model: ModelOf,
    guesses: [i64; 5],
    bound: i64,
    window: Option<i64>,
    /// No text has more tokens than bytes.
    bytes: i64,
    answer: Answer,
}

impl Sent {
    /// A run speaks only about its own requests.
    fn is_of(&self, run_id: &str, entry_id: &str) -> bool {
        self.run_id == run_id && self.entry_id == entry_id
    }
}

/// A request as the worker has given it. `body` is what the provider gets.
#[derive(Debug, Clone, Copy)]
pub struct Call<'a> {
    pub run_id: &'a str,
    pub entry_id: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub body: &'a str,
}

#[derive(Debug, Default)]
pub struct Growth {
    waiting: Mutex<VecDeque<Sent>>,
    /// What each run has said about its model.
    told: Mutex<HashMap<String, Told>>,
    /// What the pairs of a model say, with the number of the newest pair that it was made from.
    learned: Mutex<HashMap<ModelOf, (i64, Arc<Learned>)>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn whole(number: usize) -> i64 {
    i64::try_from(number).unwrap_or(i64::MAX)
}

fn tokens(number: u64) -> i64 {
    i64::try_from(number).unwrap_or(i64::MAX)
}

fn pair_of(kept: &Kept) -> Pair {
    // The table has no number below zero.
    let of = |number: i64| u64::try_from(number).unwrap_or(0);
    Pair {
        at_ms: kept.at_ms,
        guesses: kept.pair.guesses.map(of),
        bound: of(kept.pair.bound),
        reported: kept.pair.reported.map(of),
        window: kept.pair.window.map(of),
    }
}

/// The pairs of these rows, which come with the newest first. The clock of a computer can be ahead for a while. So no row counts as newer
/// than the one that came after it, or for a year the rows of that day would be the newest.
fn in_order<'a>(rows: impl Iterator<Item = &'a Kept>) -> Vec<Pair> {
    let mut latest = i64::MAX;
    rows.map(|kept| {
        latest = latest.min(kept.at_ms);
        Pair {
            at_ms: latest,
            ..pair_of(kept)
        }
    })
    .collect()
}

/// Whether a request went to the model that the run has named. A run can ask another one beside it, whose version nobody has said.
fn is_same(named: &str, provider_id: &str, model_id: &str) -> bool {
    named == model_id
        || named
            .strip_prefix(provider_id)
            .and_then(|rest| rest.strip_prefix('/'))
            == Some(model_id)
}

impl Growth {
    /// Weighs a request that has just left. False: no row can come of it.
    pub fn has_left(&self, app: &App, call: &Call<'_>, answer: Answer) -> bool {
        let Call {
            run_id,
            entry_id,
            provider_id,
            model_id,
            body,
        } = *call;
        if app.tokenizers.is_exact(model_id) {
            return false;
        }
        // Without the version of the model a row would be about nobody.
        let setup = self.setup_of(&app.ledger, run_id);
        let Some(setup) = setup.filter(|one| is_same(&one.model, provider_id, model_id)) else {
            return false;
        };
        let Some(weighed) = weigh_body(body) else {
            return false;
        };
        let sent = Sent {
            run_id: run_id.to_owned(),
            entry_id: entry_id.to_owned(),
            model: ModelOf {
                provider_id: provider_id.to_owned(),
                model_id: model_id.to_owned(),
                model_version: setup.model_version,
                quantization: setup.quantization,
            },
            guesses: weighed.guesses().map(tokens),
            bound: tokens(weighed.bound()),
            window: setup.window,
            bytes: whole(body.len()),
            answer,
        };
        let mut waiting = locked(&self.waiting);
        // What is said later about the same request counts.
        waiting.retain(|one| !one.is_of(run_id, entry_id));
        while waiting.len() >= MOST_WAITING {
            waiting.pop_front();
        }
        waiting.push_back(sent);
        true
    }

    /// The model of the run, as it has said it itself. A run asks for this before each request, so only its new events are read.
    fn setup_of(&self, ledger: &Ledger, run_id: &str) -> Option<Setup> {
        let known = locked(&self.told).get(run_id).cloned().unwrap_or_default();
        // intentionally ignored: a run whose events cannot be read has other troubles, and here it only leaves no row
        let told = token_pairs::setup_of(ledger, run_id, &known).ok()?;
        let setup = told.setup.clone();
        let mut runs = locked(&self.told);
        if runs.len() >= MOST_RUNS && !runs.contains_key(run_id) {
            runs.clear();
        }
        runs.insert(run_id.to_owned(), told);
        setup
    }

    /// Keeps the row of a request whose reservation is settled now, in the same transaction. `reported`: the whole input, as the provider
    /// has counted it. `was_made`: false when the provider has done nothing for it.
    pub fn is_settled(
        &self,
        ledger: &Ledger,
        tx: &Transaction<'_>,
        (run_id, entry_id): (&str, &str),
        reported: Option<i64>,
        was_made: bool,
    ) {
        let sent = {
            let mut waiting = locked(&self.waiting);
            let at = waiting.iter().position(|one| one.is_of(run_id, entry_id));
            at.and_then(|at| waiting.remove(at))
        };
        let Some(sent) = sent else {
            return;
        };
        let is_possible = reported.is_some_and(|number| number > 0 && number <= sent.bytes);
        let was_too_long = !was_made && sent.answer.was_too_long();
        if !(was_made && is_possible) && !was_too_long {
            return;
        }
        // What the disk still has is for the settlement itself. A row that finds no space would take the settlement with it.
        if ledger.disk_is_low().unwrap_or(true) {
            return;
        }
        let pair = TokenPair {
            guesses: sent.guesses,
            bound: sent.bound,
            reported: reported.filter(|_| was_made),
            window: sent.window,
        };
        // intentionally ignored: the money of the request is settled whether the row is kept or not
        let _ = token_pairs::keep_in(ledger, tx, &sent.model, &pair);
    }
}

impl Growth {
    /// How often in the last 30 days the plain guess was in the way of this model, whatever its version was. It is only counted.
    pub fn worth(ledger: &Ledger, provider_id: &str, model_id: &str) -> Result<Worth, LedgerError> {
        let now_ms = ledger.now_ms();
        let since = now_ms - WORTH_DAYS * 86_400_000;
        let pairs = token_pairs::of_model(ledger, provider_id, model_id)?;
        let pairs: Vec<Pair> = pairs.iter().map(pair_of).collect();
        let shortened = token_pairs::compactions(ledger, model_id, NO_TOKENIZER, since)?;
        let of = |number: i64| u64::try_from(number).unwrap_or(0);
        let shortened: Vec<Shortened> = shortened
            .iter()
            .map(|one| Shortened {
                at_ms: one.at_ms,
                believed: of(one.believed),
                reserve: of(one.reserve),
            })
            .collect();
        Ok(worth(&pairs, &shortened, now_ms))
    }

    /// Of a model without any pair nothing was learned.
    pub fn learned_of(
        &self,
        ledger: &Ledger,
        model: Option<&ModelOf>,
    ) -> Result<Arc<Learned>, LedgerError> {
        model.map_or_else(
            || Ok(Arc::new(learn(&[]))),
            |model| self.learned(ledger, model),
        )
    }

    /// What the pairs of exactly this model say. It is worked out once for each new pair, and only when somebody asks.
    pub fn learned(&self, ledger: &Ledger, model: &ModelOf) -> Result<Arc<Learned>, LedgerError> {
        let newest = token_pairs::newest(ledger, &model.provider_id, &model.model_id)?;
        let Some((newest, _)) = newest else {
            return Ok(Arc::new(learn(&[])));
        };
        if let Some((number, known)) = locked(&self.learned).get(model)
            && *number == newest
        {
            return Ok(Arc::clone(known));
        }
        // Without the lock: others count in the meantime. Two that ask at once work out the same thing.
        let rows = token_pairs::of_model(ledger, &model.provider_id, &model.model_id)?;
        let pairs = in_order(rows.iter().filter(|kept| kept.model == *model));
        let found = Arc::new(learn(&pairs));
        let mut learned = locked(&self.learned);
        if learned.len() >= MOST_MODELS {
            learned.clear();
        }
        learned.insert(model.clone(), (newest, Arc::clone(&found)));
        Ok(found)
    }
}
