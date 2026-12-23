//! Handlers for the namespaces whose records the ledger keeps: flags, cron, profiles, memory, arena and ideas
//! (plan Appendix B). Each is a thin call over the ledger's function, with its parameters decoded as the
//! ledger takes them. Methods that no ledger function serves yet stay out of the table's `Registered` state.

use super::{Context, decode, ledger_call};
use crate::errors::KernelError;
use harness_ledger::arena::{NewArenaRun, NewExperiment, NewResult};
use harness_ledger::cron::NewJob;
use harness_ledger::evolution::ideas::{self, IdeaState};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::lists;
use harness_ledger::memory;
use harness_ledger::profiles;
use harness_ledger::{arena, cron};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
struct FlagRef {
    flag_id: String,
    model_id: String,
}

/// `flags.set`: one flag's setting for one model.
pub fn flags_set(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: FlagSetting| {
        flags::set(ledger, &request).map(|()| json!({"saved": true}))
    })
}

/// `flags.get`: whether a flag is on for a model, and how often it has fired.
pub fn flags_get(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: FlagRef| {
        let enabled = flags::enabled(ledger, &request.flag_id, &request.model_id)?;
        let times_fired = flags::times_fired(ledger, &request.flag_id, &request.model_id)?;
        Ok(json!({"enabled": enabled, "times_fired": times_fired}))
    })
}

#[derive(Serialize, Deserialize)]
struct JobRef {
    job_id: String,
}

/// `cron.register`: a new scheduled job.
pub fn cron_register(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewJob| {
        cron::register(ledger, &request)
    })
}

/// `cron.pause`: the job does not run until it is resumed.
pub fn cron_pause(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: JobRef| {
        cron::set_enabled(ledger, &request.job_id, false)
    })
}

/// `cron.resume`: the job runs again on its schedule.
pub fn cron_resume(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: JobRef| {
        cron::set_enabled(ledger, &request.job_id, true)
    })
}

/// `cron.history`: the executions of one job, as the ledger keeps them.
pub fn cron_history(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: JobRef| {
        cron::history(ledger, &request.job_id)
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
}

/// `profiles.stage`: a new profile, staged until it is verified (M2.1).
pub fn profiles_stage(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ProfileStage| {
        profiles::register(
            ledger,
            &request.profile_id,
            &request.model_id,
            &request.model_version,
            &request.settings,
        )
    })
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

/// `arena.register_experiment`: a new experiment, with its candidates and splits.
pub fn arena_register_experiment(
    context: &Context<'_>,
    params: &Value,
) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewExperiment| {
        arena::register(ledger, &request).map(|()| json!({"registered": true}))
    })
}

/// `arena.record_run`: a run of an experiment starts.
pub fn arena_record_run(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: NewArenaRun| {
        arena::start_run(ledger, &request).map(|()| json!({"started": true}))
    })
}

/// `arena.record_result`: the result of one run.
pub fn arena_record_result(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: ArenaResultRequest| {
        arena::record_result(ledger, &request.arena_run_id, &request.result)
            .map(|()| json!({"recorded": true}))
    })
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
    ledger_call(context, params, |ledger, request: IdeaAdd| {
        ideas::add(
            ledger,
            &request.source_url,
            request.source_version.as_deref(),
            request.license.as_deref(),
            &request.summary,
        )
    })
}

#[derive(Serialize, Deserialize)]
struct IdeaMove {
    idea_id: String,
    to: IdeaState,
    reason: Option<String>,
}

/// `ideas.resolve`: moves an idea to its next state, with the reason when there is one.
pub fn ideas_resolve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    ledger_call(context, params, |ledger, request: IdeaMove| {
        ideas::move_to(
            ledger,
            &request.idea_id,
            request.to,
            request.reason.as_deref(),
        )
    })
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
    reply(memory::index_sync(
        context.app.ledger.as_ref(),
        &request.project_id,
    ))
}

#[derive(Serialize, Deserialize)]
struct ExecutionReport {
    job_id: String,
    scheduled_utc: String,
    started_utc: String,
    finished_utc: String,
    ok: bool,
    tokens_used: i64,
}

/// `cron.record_execution`: one finished execution of a scheduled moment (system only). A moment that is
/// already recorded, or a paused job, is a state conflict and records nothing.
pub fn cron_record_execution(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ExecutionReport = decode(params)?;
    let recorded = cron::record(
        context.app.ledger.as_ref(),
        &request.job_id,
        &request.scheduled_utc,
        &request.started_utc,
        &request.finished_utc,
        request.ok,
        request.tokens_used,
    )
    .map_err(KernelError::from)?;
    match recorded {
        Some(execution) => serde_json::to_value(&execution).map_err(|_| KernelError::internal()),
        None => Err(KernelError::new(
            -32002,
            "ERR_COMMAND_CONFLICT",
            "that scheduled moment is already recorded, or the job is paused",
        )),
    }
}
