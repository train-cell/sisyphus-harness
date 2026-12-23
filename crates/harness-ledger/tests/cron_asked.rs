//! A run that a person asks for (plan §13, H9): the request is kept with the job until a run begins, beside the plan and not in it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{fresh_clocked, open_at};
use harness_ledger::clock::{FixedClock, utc_millis};
use harness_ledger::cron::{
    self, Ending, ExecutionRecord, JobRecord, MissedRunPolicy, Moment, NewJob, OriginKind,
};
use harness_ledger::{Ledger, LedgerError, Result};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use serde_json::{Map, Value, json};
use std::sync::Arc;

const PLANNED: &str = "2026-12-23T19:00:00.000Z";
const NEXT: &str = "2026-12-23T20:00:00.000Z";
const ASKED: &str = "2026-12-23T18:00:00.000Z";
const BEGUN: &str = "2026-12-23T18:00:05.000Z";

struct World {
    home: common::Home,
    ledger: Ledger,
    clock: Arc<FixedClock>,
    job: JobRecord,
}

fn world(trigger: Value, next_run_utc: Option<&str>) -> World {
    let (home, ledger, clock) = fresh_clocked();
    let job = NewJob {
        job_id: None,
        name: "κάθε ώρα".into(),
        trigger,
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of("job"),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: next_run_utc.map(str::to_owned),
    };
    let job = cron::register(&ledger, &job).unwrap();
    World {
        home,
        ledger,
        clock,
        job,
    }
}

fn hourly() -> World {
    world(
        json!({"kind": "cron_expression", "expression": "0 * * * *"}),
        Some(PLANNED),
    )
}

impl World {
    fn trigger(&self, event: Option<&str>) -> Result<JobRecord> {
        self.ledger
            .write(|tx| cron::trigger_now_in(&self.ledger, tx, &self.job.job_id, event))
    }

    fn moment(&self, scheduled: &str) -> Moment {
        Moment {
            job_id: self.job.job_id.clone(),
            scheduled_utc: scheduled.into(),
            at_utc: scheduled.into(),
            next_run_utc: None,
            answers_utc: None,
            summary: Map::new(),
        }
    }

    /// Begins the run that a person asked for.
    fn answer(&self, scheduled: &str, asked: &str) -> Result<ExecutionRecord> {
        let moment = Moment {
            answers_utc: Some(asked.into()),
            ..self.moment(scheduled)
        };
        cron::begin(&self.ledger, &moment)
    }

    fn end(&self, open: &ExecutionRecord) {
        let ending = Ending {
            job_id: open.job_id.clone(),
            scheduled_utc: open.scheduled_utc.clone(),
            lease_epoch: open.lease_epoch,
            status: CronStatus::Succeeded,
            at_utc: open.started_utc.clone(),
            tokens_used: None,
            delivery_status: None,
            summary: Map::new(),
        };
        cron::end(&self.ledger, &ending).unwrap();
    }

    fn now(&self) -> JobRecord {
        cron::job(&self.ledger, &self.job.job_id).unwrap()
    }
}

fn code<T: std::fmt::Debug>(result: Result<T>) -> &'static str {
    result.unwrap_err().code()
}

#[test]
fn a_request_is_kept_beside_the_plan_until_its_run_begins() {
    let world = hourly();
    let asked = world.trigger(None).unwrap();
    assert_eq!(
        (asked.asked_utc.as_deref(), asked.next_run_utc.as_deref()),
        (Some(ASKED), Some(PLANNED))
    );
    // Asked for again before it begins, it is the same request.
    world.clock.set(world.ledger.now_ms() + 60_000);
    assert_eq!(world.trigger(None).unwrap(), asked);
    // It is on the disk.
    let again = open_at(&world.home.ledger_path());
    let kept = cron::job(&again, &world.job.job_id).unwrap();
    assert_eq!(kept.asked_utc.as_deref(), Some(ASKED));

    let begun = world.answer(BEGUN, ASKED).unwrap();
    assert_eq!(
        (begun.scheduled_utc.as_str(), begun.status.as_str()),
        (BEGUN, "running")
    );
    let after = world.now();
    assert_eq!(
        (after.asked_utc, after.next_run_utc.as_deref()),
        (None, Some(PLANNED)),
        "the schedule stays"
    );
    world.end(&begun);
    let twice = world.answer("2026-12-23T18:00:06.000Z", ASKED);
    assert_eq!(code(twice), "ERR_COMMAND_CONFLICT");
}

#[test]
fn a_request_during_a_run_waits_for_its_end() {
    let world = hourly();
    let planned = Moment {
        next_run_utc: Some(NEXT.into()),
        ..world.moment(PLANNED)
    };
    let running = cron::begin(&world.ledger, &planned).unwrap();
    world.trigger(None).unwrap();
    let later = "2026-12-23T19:10:00.000Z";
    assert_eq!(code(world.answer(later, ASKED)), "ERR_INVALID_TRANSITION");
    world.end(&running);
    assert_eq!(world.now().asked_utc.as_deref(), Some(ASKED));
    world.answer(later, ASKED).unwrap();
}

/// A planned run that begins is the run that was asked for. A moment that is skipped is none.
#[test]
fn a_planned_run_answers_a_request_and_a_skipped_moment_does_not() {
    let world = hourly();
    world.trigger(None).unwrap();
    let skipped = Moment {
        next_run_utc: Some(NEXT.into()),
        ..world.moment(PLANNED)
    };
    cron::open(&world.ledger, &skipped, CronStatus::SkippedMissed).unwrap();
    assert_eq!(world.now().asked_utc.as_deref(), Some(ASKED));
    cron::begin(&world.ledger, &world.moment(NEXT)).unwrap();
    assert_eq!(world.now().asked_utc, None);
}

#[test]
fn a_request_is_answered_only_by_a_run_and_moves_no_plan() {
    let world = hourly();
    assert_eq!(code(world.answer(BEGUN, ASKED)), "ERR_COMMAND_CONFLICT");
    world.trigger(None).unwrap();
    let wrong = Moment {
        answers_utc: Some(ASKED.into()),
        ..world.moment(BEGUN)
    };
    let skipped = cron::open(&world.ledger, &wrong, CronStatus::SkippedPressure);
    let moved = Moment {
        next_run_utc: Some(NEXT.into()),
        ..wrong.clone()
    };
    for (refused, at) in [
        (skipped, "/answers_utc"),
        (cron::begin(&world.ledger, &moved), "/next_run_utc"),
    ] {
        match refused.unwrap_err() {
            LedgerError::ContractRule { path, .. } => assert_eq!(path, at),
            other => panic!("{other}"),
        }
    }
    // A second scheduler with an older view names a request that is gone.
    assert_eq!(code(world.answer(BEGUN, PLANNED)), "ERR_COMMAND_CONFLICT");
    let now = world.now();
    assert_eq!(
        (now.asked_utc.as_deref(), now.next_run_utc.as_deref()),
        (Some(ASKED), Some(PLANNED))
    );
}

/// The pause holds the request, so a yes of the kernel is not lost. A request about a paused job is refused.
#[test]
fn a_pause_holds_a_request_and_a_paused_job_takes_none() {
    let world = hourly();
    world.trigger(None).unwrap();
    cron::set_enabled(&world.ledger, &world.job.job_id, false, None).unwrap();
    assert_eq!(code(world.answer(BEGUN, ASKED)), "ERR_INVALID_TRANSITION");
    assert_eq!(code(world.trigger(None)), "ERR_INVALID_TRANSITION");
    cron::set_enabled(&world.ledger, &world.job.job_id, true, None).unwrap();
    world.answer(BEGUN, ASKED).unwrap();
}

/// An event makes its job due, and the job then keeps its quiet hours. Many events before the run are one run.
#[test]
fn an_event_makes_the_jobs_of_this_event_due() {
    let world = world(json!({"kind": "event", "event": "project_opened"}), None);
    let due = world.trigger(Some("project_opened")).unwrap();
    assert_eq!(
        (due.next_run_utc.as_deref(), &due.asked_utc),
        (Some(ASKED), &None)
    );
    world.clock.set(utc_millis(BEGUN).unwrap());
    assert_eq!(world.trigger(Some("project_opened")).unwrap(), due);
    let begun = cron::begin(&world.ledger, &world.moment(ASKED)).unwrap();
    world.end(&begun);
    // The clock went back to the same moment. The next event gets a moment of its own.
    world.clock.set(utc_millis(ASKED).unwrap());
    let next = world.trigger(Some("project_opened")).unwrap().next_run_utc;
    assert_eq!(next.as_deref(), Some("2026-12-23T18:00:00.001Z"));
    for (event, other) in [("other", world), ("project_opened", hourly())] {
        match other.trigger(Some(event)).unwrap_err() {
            LedgerError::ContractRule { path, .. } => assert_eq!(path, "/event"),
            wrong => panic!("{wrong}"),
        }
    }
}
