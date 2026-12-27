//! Handlers for the jobs of the scheduler (plan §13, Appendix B): people register, pause, resume and start them, and the scheduler
//! writes down what it did with each moment.

use super::guarded::once;
use super::records::Listing;
use super::trust::open_run;
use super::trust_approvals::question;
use super::{Context, decode, given, ledger_call, write, write_with};
use crate::errors::KernelError;
use crate::proposed_jobs::{self, Wanted};
use crate::session::Principal;
use crate::trust::call;
use harness_ledger::clock::utc_text;
use harness_ledger::cron::{
    self, Ending, HistoryQuery, MissedRunPolicy, Moment, NewJob, OriginKind, Pause, PausedBy,
};
use harness_ledger::error::LedgerError;
use harness_ledger::{Space, lists, runs};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// The members of a new job as the contract `CronJob` names them. The server sets `enabled`, the run fields and
/// the failure count, so a request does not carry them.
#[derive(Serialize, Deserialize)]
struct NewJobRequest {
    job_id: Option<String>,
    name: String,
    trigger: Value,
    timezone: String,
    origin_kind: OriginKind,
    blueprint_sha256: String,
    delivery_channel: Option<String>,
    quiet_hours: Option<Value>,
    missed_run_policy: MissedRunPolicy,
    permissions: Value,
    next_run_utc: Option<String>,
}

/// `cron.register`: a new scheduled job. The answer is the stored `CronJob`. A repeat with the same command ID
/// gives the first answer.
pub fn cron_register(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "cron.register",
        params,
        |ledger, tx, request: NewJobRequest| {
            let job = NewJob {
                job_id: request.job_id,
                name: request.name,
                trigger: request.trigger,
                timezone: request.timezone,
                origin_kind: request.origin_kind,
                blueprint_sha256: request.blueprint_sha256,
                delivery_channel: request.delivery_channel,
                quiet_hours: request.quiet_hours,
                missed_run_policy: request.missed_run_policy,
                permissions: request.permissions,
                next_run_utc: request.next_run_utc,
            };
            let record = cron::register_in(ledger, tx, &job)?;
            serde_json::to_value(record)
                .map_err(|_| LedgerError::Internal("a job does not serialize".into()))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct Proposal {
    run_id: String,
    lease_epoch: i64,
    job: Wanted,
}

/// `cron.propose`: a run wants a job, and the owner is asked. Nothing is registered: the yes to the question does that
/// (`crate::proposed_jobs`). The answer is the question.
pub fn cron_propose(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: Proposal = decode(params)?;
    let app = context.app;
    let run = runs::get(&app.ledger, &ask.run_id)?;
    if run.lease_epoch != ask.lease_epoch {
        return Err(KernelError::stale_lease());
    }
    open_run(&run)?;
    once(
        context,
        "cron.propose",
        params,
        || Ok(json!({})),
        || {
            let asked = proposed_jobs::ask(context, &ask.run_id, &ask.job)?;
            let approvals = app.trust.approvals()?;
            let acting = call(|| approvals.owner_devices())?;
            question(&asked, &acting)
        },
    )
}

fn job_value(record: &cron::JobRecord) -> Result<Value, LedgerError> {
    serde_json::to_value(record)
        .map_err(|_| LedgerError::Internal("a job does not serialize".into()))
}

/// The members of a pause: the job, and the `enabled` state the caller saw, when it names one.
#[derive(Serialize, Deserialize)]
struct JobPause {
    job_id: String,
    expected: Option<bool>,
}

/// `cron.pause`: the job does not run until it is resumed. An `expected` that is not the job's state now is
/// `ERR_STALE_BASE`. A job whose row cannot be read is paused too, and the answer is then null. The job keeps who paused it and when: the
/// owner over their own connection, or a program of the harness.
pub fn cron_pause(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let by = match context.principal {
        Principal::Owner => PausedBy::Owner,
        _ => PausedBy::Program,
    };
    write(
        context,
        "cron.pause",
        params,
        |ledger, tx, request: JobPause| {
            let pause = Pause {
                at_utc: utc_text(ledger.now_ms()),
                by,
            };
            let paused = cron::pause_in(tx, &request.job_id, request.expected, &pause)?;
            paused.as_ref().map_or(Ok(Value::Null), job_value)
        },
    )
}

/// The members of a resume. `next_run_utc` is the new plan: without it the old one stays, and its moments count as missed.
/// `replaces_utc` is the plan that the caller saw on an active job.
#[derive(Serialize, Deserialize)]
struct JobResume {
    job_id: String,
    expected: Option<bool>,
    next_run_utc: Option<String>,
    replaces_utc: Option<String>,
}

/// `cron.resume`: the job runs again on its schedule, and its failures in a row are forgotten. The same `expected` rule as
/// `cron.pause`.
///
/// With `replaces_utc` the job was never paused. A clock that was wrong left its plan too far ahead, and the scheduler moves it back: the
/// failures stay, and a plan that has changed since is `ERR_STALE_BASE`.
pub fn cron_resume(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "cron.resume",
        params,
        |_, tx, request: JobResume| {
            let (id, next) = (&request.job_id, request.next_run_utc.as_deref());
            let refuse = |path: &str, why: &str| LedgerError::ContractRule {
                path: path.into(),
                message: why.into(),
            };
            let job = match (request.replaces_utc.as_deref(), next, request.expected) {
                (None, next, expected) => cron::resume_in(tx, id, expected, next),
                (Some(_), None, _) => Err(refuse(
                    "/next_run_utc",
                    "whoever replaces a plan names the new one",
                )),
                (Some(_), _, Some(_)) => Err(refuse(
                    "/expected",
                    "only the plan of an active job is replaced",
                )),
                (Some(replaces), Some(next), None) => cron::plan_again_in(tx, id, replaces, next),
            }?;
            job_value(&job)
        },
    )
}

/// The members of a run now. A person asks without an event. The host names the event that has come.
#[derive(Serialize, Deserialize)]
struct JobTrigger {
    job_id: String,
    event: Option<String>,
}

/// `cron.trigger_now`: the job runs now, besides its schedule. The answer is the job and no result, because the scheduler starts the run
/// with its next look, or when the job is free: until then the job has `asked_utc`. With an `event` the job is due as if by its schedule.
pub fn cron_trigger_now(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "cron.trigger_now",
        params,
        |ledger, tx, request: JobTrigger| {
            let event = request.event.as_deref();
            job_value(&cron::trigger_now_in(ledger, tx, &request.job_id, event)?)
        },
    )
}

#[derive(Serialize, Deserialize)]
struct HistoryRequest {
    job_id: String,
    status: Option<CronStatus>,
    before_utc: Option<String>,
    limit: Option<u32>,
}

/// Without a limit an answer has so many executions.
const HISTORY_PAGE: u32 = 100;

/// `cron.history`: the executions of one job, the newest moment first. `before_utc` asks for the page after a moment.
pub fn cron_history(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: HistoryRequest| {
        cron::history(
            ledger,
            &HistoryQuery {
                job_id: request.job_id,
                status: request.status,
                before_utc: request.before_utc,
                limit: request.limit.unwrap_or(HISTORY_PAGE),
            },
        )
    })
}

/// `cron.list`: the cron jobs, a page at a time. A job whose row cannot be read is named in `unreadable`, and the others stay.
pub fn cron_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        lists::cron_jobs(ledger, request.limit, request.cursor.as_deref())
    })
}

#[derive(Serialize, Deserialize)]
struct ExecutionReport {
    job_id: String,
    scheduled_utc: String,
    status: CronStatus,
    at_utc: String,
    lease_epoch: Option<i64>,
    #[serde(default, deserialize_with = "given")]
    next_run_utc: Option<Option<String>>,
    answers_utc: Option<String>,
    tokens_used: Option<i64>,
    delivery_status: Option<String>,
    summary: Option<Map<String, Value>>,
}

/// The steps of an execution that one report can be.
enum Step {
    Open(Moment),
    TakeOver(i64),
    End(Ending),
}

impl ExecutionReport {
    /// What this report says. A member that has nothing to say in its step is refused, because its writer meant something else.
    fn step(self) -> Result<Step, LedgerError> {
        let refuse = |path: &str, why: &str| {
            Err(LedgerError::ContractRule {
                path: path.into(),
                message: why.into(),
            })
        };
        let has_result = self.tokens_used.is_some() || self.delivery_status.is_some();
        let Some(lease_epoch) = self.lease_epoch else {
            let next_run_utc = match (self.next_run_utc, &self.answers_utc) {
                (Some(next), None) => next,
                (None, Some(_)) => None,
                (Some(_), Some(_)) => {
                    return refuse(
                        "/next_run_utc",
                        "a run that was asked for leaves the plan as it is",
                    );
                }
                (None, None) => {
                    return refuse(
                        "/next_run_utc",
                        "whoever decides a moment says what is planned after it, or null",
                    );
                }
            };
            if has_result {
                return refuse("/tokens_used", "what begins now has no result");
            }
            return Ok(Step::Open(Moment {
                job_id: self.job_id,
                scheduled_utc: self.scheduled_utc,
                at_utc: self.at_utc,
                next_run_utc,
                answers_utc: self.answers_utc,
                summary: self.summary.unwrap_or_default(),
            }));
        };
        if self.next_run_utc.is_some() {
            return refuse("/next_run_utc", "the plan was made when it began");
        }
        if self.answers_utc.is_some() {
            return refuse("/answers_utc", "the request was answered when it began");
        }
        if self.status == CronStatus::Running {
            if has_result || self.summary.is_some() {
                return refuse("/summary", "to take over changes the lease only");
            }
            return Ok(Step::TakeOver(lease_epoch));
        }
        Ok(Step::End(Ending {
            job_id: self.job_id,
            scheduled_utc: self.scheduled_utc,
            lease_epoch,
            status: self.status,
            at_utc: self.at_utc,
            tokens_used: self.tokens_used,
            delivery_status: self.delivery_status,
            summary: self.summary.unwrap_or_default(),
        }))
    }
}

/// `cron.record_execution`: what the scheduler did with a planned moment (system only). The status and the lease say which step it is:
///
/// - `running` without a lease begins the moment, `skipped_*` decides that it does not run. Both name the next moment or null;
/// - `running` with `answers_utc` begins the run that a person asked for, and the plan stays as it is;
/// - `running` with a lease takes the execution over from a scheduler that is gone;
/// - `succeeded`, `failed` and `cancelled` with the lease end it.
///
/// The answer is the stored `CronExecution`. A moment that was decided before is `ERR_COMMAND_CONFLICT`, and a plan that has come back to
/// it goes on behind it.
pub fn cron_record_execution(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    // What has run is written down on a full disk too. A new run is not begun there.
    let space = if params.get("lease_epoch").is_some_and(Value::is_i64) {
        Space::Reserve
    } else {
        Space::Normal
    };
    let mut decided = None;
    let answer = write_with(
        space,
        context,
        "cron.record_execution",
        params,
        |ledger, tx, report: ExecutionReport| {
            let (job_id, scheduled) = (report.job_id.clone(), report.scheduled_utc.clone());
            let status = report.status;
            let execution = match report.step()? {
                Step::Open(moment) => {
                    let opened = cron::open_in(ledger, tx, &moment, status);
                    let is_planned = moment.answers_utc.is_none();
                    if is_planned && matches!(opened, Err(LedgerError::CommandConflict)) {
                        decided = Some(moment);
                    }
                    opened
                }
                Step::TakeOver(lease) => cron::take_over_in(tx, &job_id, &scheduled, lease),
                Step::End(ending) => cron::end_in(tx, &ending),
            }?;
            serde_json::to_value(execution)
                .map_err(|_| LedgerError::Internal("an execution does not serialize".into()))
        },
    );
    // A refusal keeps nothing of its transaction, so the plan has one of its own.
    if let Some(moment) = decided {
        let ledger = &context.app.ledger;
        ledger.write(|tx| cron::pass_decided_in(tx, &moment))?;
    }
    answer
}
