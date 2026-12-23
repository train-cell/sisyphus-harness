//! The plan of a job under two schedulers with old views, kills, a person who asks, pauses and resumes, and a clock that jumps both
//! ways (plan H9). Whatever happens, no moment begins twice, one execution of a job runs at a time, the job never stops for good, and what
//! a person asked for waits until a run begins.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use harness_ledger::clock::{FixedClock, utc_millis, utc_text};
use harness_ledger::cron::{
    self, Ending, ExecutionRecord, HistoryQuery, JobRecord, MissedRunPolicy, Moment, NewJob,
    OriginKind,
};
use harness_ledger::{Ledger, LedgerError};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use proptest::prelude::*;
use serde_json::{Map, json};
use std::collections::BTreeSet;
use std::sync::Arc;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;

#[derive(Debug, Clone)]
enum Step {
    /// The clock jumps, or time goes by.
    Clock(i64),
    /// A scheduler reads the job, and acts on it perhaps much later.
    Reads(usize),
    Acts(usize),
    /// The worker is done, and the scheduler with this lease says so.
    Ends(i64),
    TakesOver(i64),
    AsksNow,
    /// A scheduler sees that the plan is further ahead than the next hour, and moves it back.
    PlansAgain(usize),
    Pauses,
    Resumes,
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        2 => (-180_i64..180).prop_map(Step::Clock),
        3 => (0..2_usize).prop_map(Step::Reads),
        4 => (0..2_usize).prop_map(Step::Acts),
        2 => (0..3_i64).prop_map(Step::Ends),
        1 => (0..3_i64).prop_map(Step::TakesOver),
        1 => Just(Step::AsksNow),
        2 => (0..2_usize).prop_map(Step::PlansAgain),
        1 => Just(Step::Pauses),
        1 => Just(Step::Resumes),
    ]
}

struct World {
    _home: common::Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
    job_id: String,
    views: [JobRecord; 2],
    begun: BTreeSet<String>,
    /// The kernel said yes to a person, and no run has begun since.
    is_owed: bool,
}

/// The job runs at every full hour.
const fn hour_after(ms: i64) -> i64 {
    (ms.div_euclid(HOUR) + 1) * HOUR
}

impl World {
    fn new() -> Self {
        let (home, ledger, clock) = common::fresh_clocked();
        let job = NewJob {
            job_id: None,
            name: "κάθε ώρα".into(),
            trigger: json!({"kind": "cron_expression", "expression": "0 * * * *"}),
            timezone: "Europe/Athens".into(),
            origin_kind: OriginKind::Human,
            blueprint_sha256: common::hash_of("job"),
            delivery_channel: None,
            quiet_hours: None,
            missed_run_policy: MissedRunPolicy::RunAll,
            permissions: json!([]),
            next_run_utc: Some(utc_text(hour_after(ledger.now_ms()))),
        };
        let job = cron::register(&ledger, &job).unwrap();
        Self {
            _home: home,
            clock,
            job_id: job.job_id.clone(),
            views: [job.clone(), job],
            begun: BTreeSet::new(),
            is_owed: false,
            ledger,
        }
    }

    fn running(&self) -> Vec<ExecutionRecord> {
        let query = HistoryQuery {
            job_id: self.job_id.clone(),
            status: Some(CronStatus::Running),
            before_utc: None,
            limit: 10,
        };
        cron::history(&self.ledger, &query).unwrap()
    }

    /// What a scheduler does with the job as it read it: the kernel method and its answer to a moment that was decided before.
    fn acts(&mut self, view: &JobRecord) {
        if !view.enabled {
            return;
        }
        let now = self.ledger.now_ms();
        let due = |planned: &String| utc_millis(planned).unwrap() <= now;
        let planned = view.next_run_utc.clone().filter(due);
        let answers_utc = view.asked_utc.clone().filter(|_| planned.is_none());
        if planned.is_none() && answers_utc.is_none() {
            return;
        }
        let next = |planned: &String| utc_text(hour_after(utc_millis(planned).unwrap()));
        let moment = Moment {
            job_id: self.job_id.clone(),
            next_run_utc: planned.as_ref().map(next),
            answers_utc,
            scheduled_utc: planned.unwrap_or_else(|| utc_text(now)),
            at_utc: utc_text(now),
            summary: Map::new(),
        };
        match cron::begin(&self.ledger, &moment) {
            Ok(begun) => {
                assert!(
                    self.begun.insert(begun.scheduled_utc),
                    "a moment began twice"
                );
                self.is_owed = false;
            }
            Err(LedgerError::CommandConflict) if moment.answers_utc.is_none() => {
                let pass =
                    |tx: &harness_ledger::Transaction<'_>| cron::pass_decided_in(tx, &moment);
                self.ledger.write(pass).unwrap();
            }
            Err(error) => assert!(
                ["ERR_COMMAND_CONFLICT", "ERR_INVALID_TRANSITION"].contains(&error.code()),
                "{error}"
            ),
        }
    }

    fn ends(&self, lease_epoch: i64) {
        for open in self.running() {
            let ending = Ending {
                job_id: self.job_id.clone(),
                scheduled_utc: open.scheduled_utc,
                lease_epoch,
                status: CronStatus::Succeeded,
                at_utc: utc_text(self.ledger.now_ms()),
                tokens_used: None,
                delivery_status: None,
                summary: Map::new(),
            };
            let ended = cron::end(&self.ledger, &ending);
            assert_eq!(ended.is_ok(), open.lease_epoch == lease_epoch);
        }
    }

    fn resumes(&self) {
        let next = utc_text(hour_after(self.ledger.now_ms()));
        self.ledger
            .write(|tx| cron::resume_in(tx, &self.job_id, None, Some(&next)))
            .unwrap();
    }

    /// What a scheduler does with a job as it read it, when a clock that was wrong left the plan too far ahead.
    fn plans_again(&self, view: &JobRecord) {
        let Some(planned) = view.next_run_utc.as_ref().filter(|_| view.enabled) else {
            return;
        };
        let mut hour = hour_after(self.ledger.now_ms());
        while self.begun.contains(&utc_text(hour)) {
            hour += HOUR;
        }
        if utc_millis(planned).unwrap() <= hour {
            return;
        }
        let before = cron::job(&self.ledger, &self.job_id).unwrap();
        let again = self
            .ledger
            .write(|tx| cron::plan_again_in(tx, &self.job_id, planned, &utc_text(hour)));
        match again {
            Ok(job) => assert_eq!(job.consecutive_failures, before.consecutive_failures),
            Err(error) => {
                assert!(
                    ["ERR_STALE_BASE", "ERR_INVALID_TRANSITION"].contains(&error.code()),
                    "{error}"
                );
                assert_eq!(cron::job(&self.ledger, &self.job_id).unwrap(), before);
            }
        }
    }

    fn takes(&mut self, step: &Step) {
        match step {
            Step::Clock(minutes) => self.clock.set(self.ledger.now_ms() + minutes * MINUTE),
            Step::Reads(who) => self.views[*who] = cron::job(&self.ledger, &self.job_id).unwrap(),
            Step::Acts(who) => self.acts(&self.views[*who].clone()),
            Step::Ends(lease) => self.ends(*lease),
            Step::TakesOver(lease) => {
                for open in self.running() {
                    let take = |tx: &harness_ledger::Transaction<'_>| {
                        cron::take_over_in(tx, &self.job_id, &open.scheduled_utc, *lease)
                    };
                    let taken = self.ledger.write(take);
                    assert_eq!(taken.is_ok(), open.lease_epoch == *lease);
                }
            }
            Step::AsksNow => {
                let ask = |tx: &harness_ledger::Transaction<'_>| {
                    cron::trigger_now_in(&self.ledger, tx, &self.job_id, None)
                };
                match self.ledger.write(ask) {
                    Ok(_) => self.is_owed = true,
                    Err(error) => assert_eq!(error.code(), "ERR_INVALID_TRANSITION"),
                }
            }
            Step::PlansAgain(who) => self.plans_again(&self.views[*who]),
            Step::Pauses => {
                cron::set_enabled(&self.ledger, &self.job_id, false, None).unwrap();
            }
            Step::Resumes => self.resumes(),
        }
        assert!(self.running().len() <= 1);
        let job = cron::job(&self.ledger, &self.job_id).unwrap();
        assert_eq!(job.asked_utc.is_some(), self.is_owed, "{step:?}");
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 96, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn no_moment_begins_twice_and_a_job_never_stops_for_good(steps in prop::collection::vec(step(), 1..60)) {
        let mut world = World::new();
        for step in &steps {
            world.takes(step);
        }
        // From here on the clock is right and one scheduler works. The job runs again at the first hour that had no run.
        for open in world.running() {
            world.ends(open.lease_epoch);
        }
        let job = cron::job(&world.ledger, &world.job_id).unwrap();
        if job.enabled {
            world.plans_again(&job);
        } else {
            world.resumes();
        }
        let before = world.begun.len();
        let mut free = hour_after(world.ledger.now_ms());
        while world.begun.contains(&utc_text(free)) {
            free += HOUR;
        }
        while world.ledger.now_ms() <= free + HOUR {
            world.takes(&Step::Clock(20));
            let now = cron::job(&world.ledger, &world.job_id).unwrap();
            world.acts(&now);
            for open in world.running() {
                world.ends(open.lease_epoch);
            }
        }
        prop_assert!(world.begun.len() > before, "the job waits for ever");
        prop_assert!(!world.is_owed, "a person waits for ever");
    }
}
