//! A real ledger in which the harness tries changes of itself: trials with their runs and what these have used, changes that come into use
//! after a real canary, and the work of a person before and after.

use super::rollouts::{DAY, Day, GOOD, PILOT, World};
use super::runs::{RUN, SESSION};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::evolution::accounts::{self, Account, Accounts, Saving};
use harness_ledger::evolution::proposals::NewProposal;
use harness_ledger::evolution::rollout;
use harness_ledger::trials::{self, NewTrial};
use harness_protocol::contracts_generated::run_generated::Surface;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

pub const TEXT: &str = "rule.greek";

/// A session that needs so many tokens.
pub const fn uses(tokens: i64) -> Day {
    Day { tokens, ..GOOD }
}

pub struct Books(pub World);

impl Books {
    pub fn new() -> Self {
        Self(World::new())
    }

    pub fn read(&self) -> Accounts {
        accounts::read(&self.0.ledger, 200).unwrap()
    }

    /// The account of the trial of this change.
    pub fn account_of(&self, candidate_id: &str) -> Account {
        let mut all = self.read().accounts.into_iter();
        all.find(|one| one.candidate_id.as_deref() == Some(candidate_id))
            .expect("a trial with this change")
    }

    /// Looks at the month, as before each trial.
    pub fn is_paused(&self) -> bool {
        accounts::judge(&self.0.ledger).unwrap().is_some()
    }

    pub fn at(&self, text: &str) {
        let millis = harness_ledger::clock::contract_millis(text).unwrap();
        self.0.clock.set(millis);
    }

    pub fn days(&self, days: i64) {
        self.0.clock.advance(days * DAY);
    }

    // ---------- trials and what they use ----------

    /// A run that asks for trials, as the calendar begins it.
    pub fn asks(&self, run: &str) {
        self.0
            .submit(SESSION, PILOT, run, None, Some(OriginId::CronRun));
        self.0.starts(run);
    }

    /// A trial for this case that `run` has asked for. The answer is its name.
    pub fn begins(&self, run: &str, case: &str, artifact: &str) -> String {
        let wish = NewTrial {
            cluster_id: case.into(),
            artifact_id: artifact.into(),
            part: "evolution".into(),
            run_id: run.into(),
        };
        let world = &self.0;
        world
            .write(|tx| trials::begin_in(&world.ledger, tx, &wish, 0, |_| Ok(())))
            .unwrap()
            .trial_id
    }

    pub fn below(&self, run: &str, above: &str, origin: Option<OriginId>) {
        self.0.submit(SESSION, PILOT, run, Some(above), origin);
        self.0.starts(run);
    }

    /// One trial with one run below it that has used so much. Its case, its part and its runs are called after `name`.
    pub fn tries(&self, name: &str, tokens: i64, cost_usd: Option<f64>) -> String {
        let (asks, works) = (format!("ask-{name}"), format!("work-{name}"));
        self.asks(&asks);
        let trial = self.begins(&asks, &format!("case-{name}"), &format!("rule.{name}"));
        self.below(&works, &asks, Some(OriginId::EvolveTrial));
        self.pays(&works, 1, tokens, cost_usd);
        trial
    }

    pub fn reserves(&self, run: &str, attempt: i64, tokens: i64, cost_usd: Option<f64>) -> String {
        let wish = Reservation {
            run_id: run.into(),
            attempt,
            provider_id: "local".into(),
            tokens_high: tokens,
            cost_usd_high: cost_usd,
            turn: None,
            model_id: None,
        };
        budget::reserve(&self.0.ledger, &wish).unwrap().entry_id
    }

    pub fn pays(&self, run: &str, attempt: i64, tokens: i64, cost_usd: Option<f64>) -> String {
        let entry = self.reserves(run, attempt, tokens, cost_usd);
        budget::settle(&self.0.ledger, &entry, 0, Some(tokens), cost_usd).unwrap();
        entry
    }

    /// One request of a run of the engine, below the run that asked for the trial. `None`: nobody knows how it ended.
    pub fn spends(&self, run: &str, tokens: i64, cost_usd: Option<f64>) -> String {
        self.below(run, RUN, Some(OriginId::EvolveTrial));
        self.pays(run, 1, tokens, cost_usd)
    }

    /// A request of a trial that has not ended.
    pub fn reserves_below(&self, run: &str, tokens: i64, cost_usd: Option<f64>) -> String {
        self.below(run, RUN, Some(OriginId::EvolveTrial));
        self.reserves(run, 1, tokens, cost_usd)
    }

    // ---------- changes in use ----------

    /// A change that came into use after a canary in which each task needed so many tokens. The answer is how many tasks had it.
    pub fn in_use(&self, id: &str, artifact: &str, each: (i64, i64)) -> i64 {
        self.in_use_with(id, artifact, each, |_| {})
    }

    pub fn in_use_with(
        &self,
        id: &str,
        artifact: &str,
        each: (i64, i64),
        edit: impl FnOnce(&mut NewProposal),
    ) -> i64 {
        let with_it = self.in_canary(id, artifact, each, edit);
        self.comes_into_use(id, artifact);
        with_it
    }

    /// The same up to the end of the canary.
    pub fn in_canary(
        &self,
        id: &str,
        artifact: &str,
        (old, new): (i64, i64),
        edit: impl FnOnce(&mut NewProposal),
    ) -> i64 {
        let world = &self.0;
        world.propose(id, artifact, id, edit);
        world.decide(id, "accept", "automatic");
        world.shadow(id).unwrap();
        world.canary(id).unwrap();
        let mut with_it = 0;
        for number in 0.. {
            let arm = world.session(&format!("{id}-{number}"), id, |arm| {
                uses(if arm == "new" { new } else { old })
            });
            with_it += i64::from(arm == "new");
            if with_it == 20 {
                break;
            }
        }
        with_it
    }

    pub fn comes_into_use(&self, id: &str, artifact: &str) {
        let world = &self.0;
        world.look(id);
        let base = world.candidate(id).baseline_sha256;
        let sha256 = world.candidate(id).candidate_sha256;
        world
            .switch(artifact, Some(id), base.as_deref(), &sha256)
            .unwrap();
    }

    /// The owner takes a change back that is in use.
    pub fn undo(&self, id: &str, artifact: &str) {
        let world = &self.0;
        let change = world.candidate(id);
        let old = change.baseline_sha256.unwrap();
        world
            .write(|tx| rollout::intend_undo_in(tx, id, "OWNER_UNDO", Some(&old), None))
            .unwrap();
        world
            .switch(artifact, None, Some(&change.candidate_sha256), &old)
            .unwrap();
    }

    /// Later work, each task in a session of its own.
    pub fn work(&self, name: &str, tasks: i64) {
        self.work_as(name, tasks, GOOD);
    }

    pub fn work_as(&self, name: &str, tasks: i64, day: Day) {
        for number in 0..tasks {
            let run = self.begins_work(&format!("{name}-{number}"));
            self.0.works(&run, day);
        }
    }

    /// The task of a new session. The answer is its run.
    pub fn begins_work(&self, session: &str) -> String {
        self.0.clock.advance(1_000);
        self.0.session_in(session, PILOT, Surface::Tui);
        let run = format!("run-{session}");
        self.0.submit(session, PILOT, &run, None, None);
        run
    }

    /// What the only change that has had a canary has saved.
    pub fn saving(&self) -> Saving {
        let told = self.read().accounts;
        let mut all = told.iter().filter_map(|one| one.saving);
        let first = all.next().expect("a change with a saving");
        assert!(all.next().is_none(), "there is more than one");
        first
    }

    pub fn goes_on(&self) -> bool {
        let world = &self.0;
        let ended = world.write(|tx| accounts::go_on_in(&world.ledger, tx));
        ended.unwrap().is_some()
    }
}
