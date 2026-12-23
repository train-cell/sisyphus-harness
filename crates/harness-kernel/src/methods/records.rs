//! Handlers for the namespaces whose records the ledger keeps: flags, cron, profiles, memory, arena and ideas
//! (plan Appendix B). Each is a thin call over the ledger's function, with its parameters decoded as the
//! ledger takes them. Methods that no ledger function serves yet stay out of the table's `Registered` state.

use super::{Context, decode, ledger_call, write, write_with};
use crate::errors::KernelError;
use harness_ledger::Space;
use harness_ledger::arena::{NewArenaRun, NewExperiment, NewResult};
use harness_ledger::cron::{Ending, HistoryQuery, MissedRunPolicy, Moment, NewJob, OriginKind};
use harness_ledger::error::LedgerError;
use harness_ledger::evolution::ideas::{self, IdeaState};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::lists;
use harness_ledger::memory;
use harness_ledger::profiles;
use harness_ledger::{arena, cron};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use harness_protocol::validate;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};

#[derive(Serialize, Deserialize)]
struct FlagRef {
    flag_id: String,
    model_id: String,
}

#[derive(Serialize, Deserialize)]
struct FlagSettingRequest {
    flag_id: String,
    model_id: String,
    value: Value,
    default_value: Value,
    proven_benefit: bool,
    evidence_run_id: Option<String>,
    expected: Option<String>,
}

/// Checks one member of a request against its contract. A refusal names the member, not only the place inside it.
fn member(path: &str, kind: &str, value: &Value) -> Result<(), LedgerError> {
    validate(kind, value).map_err(|error| LedgerError::Schema {
        code: error.code.as_str(),
        path: format!("{path}{}", error.path),
        message: error.message,
    })
}

/// `flags.set`: a flag's value and default for one model. The value and the default are checked against the
/// contract `FlagValue` before the change. The answer is the stored `FeatureFlag`, with its new revision.
pub fn flags_set(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "flags.set",
        params,
        |ledger, tx, request: FlagSettingRequest| {
            member("/flag_id", "FlagId", &json!(request.flag_id))?;
            member("/model_id", "ModelId", &json!(request.model_id))?;
            member("/value", "FlagValue", &request.value)?;
            member("/default_value", "FlagValue", &request.default_value)?;
            let record = flags::set_in(
                ledger,
                tx,
                &FlagSetting {
                    flag_id: request.flag_id,
                    model_id: request.model_id,
                    value: request.value,
                    default_value: request.default_value,
                    proven_benefit: request.proven_benefit,
                    evidence_run_id: request.evidence_run_id,
                    expected: request.expected,
                },
            )?;
            serde_json::to_value(record)
                .map_err(|_| LedgerError::Internal("a flag does not serialize".into()))
        },
    )
}

/// `flags.get`: one flag for one model, as the contract `FeatureFlag`.
pub fn flags_get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: FlagRef| {
        flags::get(ledger, &request.flag_id, &request.model_id)
    })
}

#[derive(Serialize, Deserialize)]
struct JobRef {
    job_id: String,
}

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
/// `ERR_STALE_BASE`.
pub fn cron_pause(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(context, "cron.pause", params, |_, tx, request: JobPause| {
        job_value(&cron::pause_in(tx, &request.job_id, request.expected)?)
    })
}

/// The members of a resume. `next_run_utc` is the new plan: without it the old one stays, and its moments count as missed.
#[derive(Serialize, Deserialize)]
struct JobResume {
    job_id: String,
    expected: Option<bool>,
    next_run_utc: Option<String>,
}

/// `cron.resume`: the job runs again on its schedule, and its failures in a row are forgotten. The same `expected` rule as
/// `cron.pause`.
pub fn cron_resume(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "cron.resume",
        params,
        |_, tx, request: JobResume| {
            let next = request.next_run_utc.as_deref();
            job_value(&cron::resume_in(
                tx,
                &request.job_id,
                request.expected,
                next,
            )?)
        },
    )
}

/// `cron.trigger_now`: the job is due right now, besides its schedule. The scheduler starts it with its next look, so the answer is
/// the job and no result. A job that is due already stays as it is.
pub fn cron_trigger_now(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "cron.trigger_now",
        params,
        |ledger, tx, request: JobRef| {
            job_value(&cron::trigger_now_in(ledger, tx, &request.job_id)?)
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

#[derive(Serialize, Deserialize)]
struct ProfileRef {
    profile_id: String,
}

/// `profiles.get`: one model profile.
pub fn profiles_get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ProfileRef| {
        profiles::get(ledger, &request.profile_id)
    })
}

#[derive(Serialize, Deserialize)]
struct ProfileStage {
    profile_id: String,
    model_id: String,
    model_version: String,
    settings: Value,
    // Not skipped when absent: `decode` checks the caller's keys against the serialised struct, so a `null`
    // `expected` (no revision) must still be a known key.
    #[serde(default)]
    expected: Option<String>,
}

/// `profiles.stage`: stages a profile as unverified, with its settings. The settings are checked against the
/// contract `ProfileSettings` before the change. `expected` is the `updated_at` the caller read, when it gives one.
pub fn profiles_stage(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "profiles.stage",
        params,
        |ledger, tx, request: ProfileStage| {
            member("/profile_id", "Id", &json!(request.profile_id))?;
            member("/model_id", "ModelId", &json!(request.model_id))?;
            member("/settings", "ProfileSettings", &request.settings)?;
            let record = profiles::stage_in(
                ledger,
                tx,
                &profiles::Staging {
                    profile_id: request.profile_id,
                    model_id: request.model_id,
                    model_version: request.model_version,
                    settings: request.settings,
                    expected: request.expected,
                },
            )?;
            serde_json::to_value(record)
                .map_err(|_| LedgerError::Internal("a profile does not serialize".into()))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct NoteRef {
    note_id: String,
}

/// `memory.get_note`: one note.
pub fn memory_get_note(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NoteRef| {
        memory::get(ledger, &request.note_id)
    })
}

#[derive(Serialize, Deserialize)]
struct NoteSearch {
    project_id: String,
    query: String,
    for_ai: bool,
    limit: u32,
}

/// `memory.fts_search`: notes of one project that match a query.
pub fn memory_fts_search(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NoteSearch| {
        memory::search(
            ledger,
            &request.project_id,
            &request.query,
            request.for_ai,
            request.limit,
        )
    })
}

#[derive(Serialize, Deserialize)]
struct ArenaResultRequest {
    arena_run_id: String,
    result: NewResult,
}

/// `arena.register_experiment`: a new experiment, registered before its first run. The request and the answer are
/// the contract `ExperimentRegistration`.
pub fn arena_register_experiment(
    context: &Context<'_>,
    params: &Value,
) -> Result<Value, KernelError> {
    write(
        context,
        "arena.register_experiment",
        params,
        |_, tx, request: NewExperiment| {
            let stored = arena::register_in(tx, &request)?;
            serde_json::to_value(stored)
                .map_err(|_| LedgerError::Internal("a registration does not serialize".into()))
        },
    )
}

/// `arena.record_run`: a run, when it starts or when it is done. The request and the answer are the contract `ArenaRun`.
pub fn arena_record_run(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "arena.record_run",
        params,
        |_, tx, request: NewArenaRun| {
            let stored = arena::record_run_in(tx, &request)?;
            serde_json::to_value(stored)
                .map_err(|_| LedgerError::Internal("a run does not serialize".into()))
        },
    )
}

/// `arena.record_result`: one attempt of a run. The answer is the contract `ArenaAttempt` as stored.
pub fn arena_record_result(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "arena.record_result",
        params,
        |_, tx, request: ArenaResultRequest| {
            let stored = arena::record_result_in(tx, &request.arena_run_id, &request.result)?;
            serde_json::to_value(stored)
                .map_err(|_| LedgerError::Internal("an attempt does not serialize".into()))
        },
    )
}

#[derive(Serialize, Deserialize)]
struct ExperimentRef {
    experiment_id: String,
}

/// `arena.report`: the outcome counts of an experiment, as the ledger counts them.
pub fn arena_report(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ExperimentRef| {
        arena::outcome_counts(ledger, &request.experiment_id).map(|counts| {
            let counts: Vec<Value> = counts
                .into_iter()
                .map(
                    |(arm, outcome, count)| json!({"arm": arm, "outcome": outcome, "count": count}),
                )
                .collect();
            json!({"counts": counts})
        })
    })
}

#[derive(Serialize, Deserialize)]
struct IdeaAdd {
    source_url: String,
    source_version: Option<String>,
    license: Option<String>,
    summary: String,
}

/// `ideas.add`: a new idea card, recorded from a source.
pub fn ideas_add(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ideas.add",
        params,
        |ledger, tx, request: IdeaAdd| {
            let card = ideas::add_in(
                ledger,
                tx,
                &request.source_url,
                request.source_version.as_deref(),
                request.license.as_deref(),
                &request.summary,
            )?;
            serde_json::to_value(card)
                .map_err(|_| LedgerError::Internal("an idea does not serialize".into()))
        },
    )
}

/// The members of a move: the idea, the state it moves to, the reason when there is one, and the state the caller
/// saw (`expected`), which must still be the idea's state.
#[derive(Serialize, Deserialize)]
struct IdeaMove {
    idea_id: String,
    to: IdeaState,
    reason: Option<String>,
    expected: Option<IdeaState>,
}

/// `ideas.resolve`: moves an idea to its next state, with the reason when there is one. The answer is the card.
pub fn ideas_resolve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ideas.resolve",
        params,
        |_, tx, request: IdeaMove| {
            let card = ideas::move_to_in(
                tx,
                &request.idea_id,
                request.to,
                request.reason.as_deref(),
                request.expected,
            )?;
            serde_json::to_value(card)
                .map_err(|_| LedgerError::Internal("an idea does not serialize".into()))
        },
    )
}

/// The limit and cursor of a list. A list without a limit holds 50 records.
#[derive(Serialize, Deserialize)]
pub(super) struct Listing {
    #[serde(default = "default_limit")]
    pub(super) limit: u32,
    #[serde(default)]
    pub(super) cursor: Option<String>,
}

pub(super) fn default_limit() -> u32 {
    50
}

pub(super) fn reply<R: Serialize>(answer: harness_ledger::Result<R>) -> Result<Value, KernelError> {
    let value = answer.map_err(KernelError::from)?;
    serde_json::to_value(&value).map_err(|_| KernelError::internal())
}

/// `cron.list`: the cron jobs, a page at a time.
pub fn cron_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        lists::cron_jobs(ledger, request.limit, request.cursor.as_deref())
    })
}

/// `flags.list`: the feature flags, a page at a time.
pub fn flags_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        lists::flags(ledger, request.limit, request.cursor.as_deref())
    })
}

/// `profiles.list`: the model profiles, a page at a time.
pub fn profiles_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        lists::profiles(ledger, request.limit, request.cursor.as_deref())
    })
}

/// `ideas.list`: the idea cards, a page at a time.
pub fn ideas_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: Listing| {
        lists::ideas(ledger, request.limit, request.cursor.as_deref())
    })
}

#[derive(Serialize, Deserialize)]
struct ProbationList {
    project_id: String,
    #[serde(default = "default_limit")]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}

/// `memory.list_probation`: the notes of one project that wait for a person, a page at a time.
pub fn memory_list_probation(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ProbationList = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    reply(lists::probation(
        context.app.ledger.as_ref(),
        &request.project_id,
        request.limit,
        request.cursor.as_deref(),
    ))
}

#[derive(Serialize, Deserialize)]
struct ProjectRef {
    project_id: String,
}

/// `memory.index_sync`: brings the search index of one project in line with its notes (system only).
pub fn memory_index_sync(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ProjectRef = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    write(
        context,
        "memory.index_sync",
        params,
        |_, tx, request: ProjectRef| {
            let sync = memory::index_sync_in(tx, &request.project_id)?;
            serde_json::to_value(sync)
                .map_err(|_| LedgerError::Internal("an index sync does not serialize".into()))
        },
    )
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
    tokens_used: Option<i64>,
    delivery_status: Option<String>,
    summary: Option<Map<String, Value>>,
}

/// Tells `null` from a member that was left out.
fn given<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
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
            let Some(next_run_utc) = self.next_run_utc else {
                return refuse(
                    "/next_run_utc",
                    "whoever decides a moment says what is planned after it, or null",
                );
            };
            if has_result {
                return refuse("/tokens_used", "what begins now has no result");
            }
            return Ok(Step::Open(Moment {
                job_id: self.job_id,
                scheduled_utc: self.scheduled_utc,
                at_utc: self.at_utc,
                next_run_utc,
                summary: self.summary.unwrap_or_default(),
            }));
        };
        if self.next_run_utc.is_some() {
            return refuse("/next_run_utc", "the plan was made when it began");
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
                    if matches!(opened, Err(LedgerError::CommandConflict)) {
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
