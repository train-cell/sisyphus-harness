//! The handlers of the registered methods. A method runs only after the table has checked the caller
//! (`session.rs`): a handler never decides who may call it. A handler checks the claims that concern its
//! own content, such as the project of a submitted contract.

pub mod ability;
pub mod accounts;
pub mod artifacts;
pub mod code;
pub mod cron;
pub mod entries;
mod file_questions;
pub mod gate;
pub mod goods;
pub mod guarded;
pub mod guards;
pub mod guards_machine;
pub mod jobs;
pub mod kernel;
pub mod ledger;
pub mod memory;
pub mod organs;
pub mod outbox;
mod part_run;
mod place_list;
mod place_run;
pub mod promotion;
mod provider;
pub mod records;
pub mod rollout;
pub mod route;
pub mod run;
mod sandbox_settings;
pub mod store;
pub mod token_count;
pub mod tokenizer;
mod tool_programs;
mod tool_servers;
pub mod trace;
pub mod trust;
pub mod trust_approvals;
pub mod trust_run;
pub mod work;

use crate::app::App;
use crate::errors::KernelError;
use crate::session::{Claims, Principal};
use harness_ledger::commands::{Begun, CommandKey};
use harness_ledger::{Ledger, Space};
use harness_protocol::error::{Code, ContractError};
use harness_protocol::validate;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::sync::{Arc, PoisonError};

/// What a handler may use: the app, the caller that the token named, and the claims that it made.
pub struct Context<'a> {
    pub app: &'a Arc<App>,
    pub principal: &'a Principal,
    pub caller: &'a Claims,
    /// The command ID of a writing method, when the request named one (decision 0002, "Repeats").
    pub command_id: Option<String>,
    /// The number of the connection. Locks belong to it.
    pub connection: u64,
    /// Whether the client has closed the connection. A call that waits before it begins asks, so that nothing begins for nobody.
    pub is_gone: &'a dyn Fn() -> bool,
}

impl Context<'_> {
    /// A claimed project that differs from `project` is `ERR_DENIED`, with no hint about the other project.
    pub fn check_project_claim(&self, project: &str) -> Result<(), KernelError> {
        match self.caller.project_id.as_deref() {
            Some(claimed) if claimed != project => Err(KernelError::denied()),
            _ => Ok(()),
        }
    }
}

/// The key of a command: who sent it, the project it names (empty when none), its ID and its method.
#[must_use]
pub fn command_key(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    command_id: &str,
) -> CommandKey {
    CommandKey {
        principal: context.principal.ledger_name(),
        project_id: params
            .get("project_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        command_id: command_id.to_owned(),
        method: method.to_owned(),
    }
}

/// Runs an act of the store under a command (decision 0002, "Store intents and start recovery"). With a command ID, a
/// repeat of a done command returns its first answer and changes nothing. A new command first records its intent
/// with the decision that `plan` gives: what the store must look like after the act and before it, and the answer
/// that the act gives. Then the act runs, and its answer is stored. A failed act removes its intent, so a retry runs
/// the act again. `plan` runs only for a new command, so a repeat never needs the store to be in the state before
/// the act. Without a command ID the act runs once and nothing is recorded.
pub fn act<P, F>(
    space: Space,
    context: &Context<'_>,
    method: &str,
    params: &Value,
    plan: P,
    act: F,
) -> Result<Value, KernelError>
where
    P: FnOnce() -> Result<Value, KernelError>,
    F: FnOnce() -> Result<Value, KernelError>,
{
    // One act at a time, also one without a command. A repeat that comes while the first call still acts waits for its answer, and the
    // state that `plan` records is the state in which the act runs. The lock guards no data, so a panic in an act leaves nothing
    // half-changed behind it.
    let _one_at_a_time = context
        .app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let Some(command_id) = context.command_id.as_deref() else {
        return act();
    };
    let key = command_key(context, method, params, command_id);
    let ledger = context.app.ledger.as_ref();
    // No act runs now, so an open intent is one whose last write failed, on a full disk for example. It is decided as
    // a start decides it.
    if !ledger.open_intents().map_err(KernelError::from)?.is_empty() {
        crate::intents::recover(&context.app.home, ledger, &context.app.store)
            .map_err(|_| KernelError::internal())?;
    }
    if let Some(answer) = ledger
        .command_replay(&key, params)
        .map_err(KernelError::from)?
    {
        return Ok(answer);
    }
    let decision = plan()?;
    if let Begun::Replayed(answer) = ledger
        .command_begin(space, &key, params, &decision)
        .map_err(KernelError::from)?
    {
        return Ok(answer);
    }
    crate::fault::point("kernel.store_intent.after_intent");
    match act() {
        Ok(answer) => {
            crate::fault::point("kernel.store_intent.after_act");
            ledger
                .command_finish(&key, &answer)
                .map_err(KernelError::from)?;
            Ok(answer)
        }
        Err(error) => {
            // When the intent cannot be removed, the next store command or the next start decides it.
            if let Err(abort) = ledger.command_abort(&key) {
                crate::logs::line(
                    &context.app.home,
                    &format!("command intent left open: {}", abort.code()),
                );
            }
            Err(error)
        }
    }
}

/// A write. The change runs in one ledger transaction. With a command ID it runs together with its command, so the
/// answer is stored with the change: a repeat gets the stored answer and changes nothing (decision 0002, "Repeats").
/// `params` are the request without its `command_id`; `change` gets the decoded request and the transaction.
pub fn write<T>(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    change: impl FnOnce(&Ledger, &harness_ledger::Transaction<'_>, T) -> harness_ledger::Result<Value>,
) -> Result<Value, KernelError>
where
    T: DeserializeOwned + Serialize,
{
    write_with(Space::Normal, context, method, params, change)
}

/// `write`, with the space that it may use on low disk (decision 0002, "Low disk").
pub fn write_with<T>(
    space: Space,
    context: &Context<'_>,
    method: &str,
    params: &Value,
    change: impl FnOnce(&Ledger, &harness_ledger::Transaction<'_>, T) -> harness_ledger::Result<Value>,
) -> Result<Value, KernelError>
where
    T: DeserializeOwned + Serialize,
{
    let request: T = decode(params)?;
    let ledger = context.app.ledger.as_ref();
    let answer = match context.command_id.as_deref() {
        Some(command_id) => {
            let key = command_key(context, method, params, command_id);
            ledger
                .command_with::<Value, _>(space, &key, params, |tx| change(ledger, tx, request))
                .map(|answer| answer.value)
                .map_err(KernelError::from)?
        }
        None => ledger
            .write_with(space, |tx| change(ledger, tx, request))
            .map_err(KernelError::from)?,
    };
    Ok(answer)
}

/// One handler: parameters in, result out.
pub type Handler = fn(&Context<'_>, &Value) -> Result<Value, KernelError>;

/// The handler of a registered method. `None` for a method that this build does not register.
pub fn handler(name: &str) -> Option<Handler> {
    match name {
        "ability.record_hardware" => Some(ability::record_hardware),
        "ability.hardware" => Some(ability::hardware),
        "ability.exam_plan" => Some(ability::exam_plan),
        "ability.begin_exam" => Some(ability::begin_exam),
        "ability.next_exercise" => Some(ability::next_exercise),
        "ability.judge" => Some(ability::judge_run),
        "ability.end_exam" => Some(ability::end_exam),
        "ability.level" => Some(ability::level),
        "ability.lower" => Some(ability::lower),
        "ability.brake" => Some(goods::brake_now),
        "ability.release_brake" => Some(goods::release_brake),
        "codeidx.build_graph" => Some(code::build_graph),
        "codeidx.changes" => Some(code::changes),
        "codeidx.impact" => Some(code::impact),
        "codeidx.search" => Some(code::search),
        "codeidx.read" => Some(code::read),
        "codeidx.propose_patch" => Some(code::propose_patch),
        "codeidx.open_server" => Some(code::open_server),
        "codeidx.talk_server" => Some(code::talk_server),
        "provider.has_begun" => Some(provider::has_begun),
        "provider.now" => Some(provider::now),
        "provider.open_request" => Some(provider::open_request),
        "provider.read_answer" => Some(provider::read_answer),
        "ledger.session_update" => Some(ledger::session_update),
        "ledger.record_telemetry" => Some(ledger::record_telemetry),
        "ledger.query_telemetry" => Some(ledger::query_telemetry),
        "ledger.observe" => Some(ledger::observe),
        "ledger.keep_findings" => Some(ledger::keep_findings),
        "promotion.propose" => Some(promotion::propose),
        "promotion.candidates" => Some(promotion::candidates),
        "promotion.accounts" => Some(accounts::accounts),
        "promotion.go_on" => Some(accounts::go_on),
        "promotion.reject" => Some(promotion::reject),
        "promotion.check_part" => Some(gate::check_part),
        "promotion.evaluate" => Some(gate::evaluate),
        "promotion.decision" => Some(gate::decision),
        "promotion.ask_critic" => Some(gate::ask_critic),
        "promotion.ask_owner" => Some(rollout::ask_owner),
        "promotion.approve" => Some(rollout::approve),
        "promotion.start_shadow" => Some(rollout::start_shadow),
        "promotion.start_canary" => Some(rollout::start_canary),
        "promotion.promote" => Some(rollout::promote),
        "promotion.roll_back" => Some(rollout::roll_back),
        "promotion.rollout" => Some(rollout::rollout_of),
        "promotion.versions" => Some(rollout::versions),
        "promotion.note_shadow" => Some(rollout::note_shadow),
        "promotion.drift_check" => Some(goods::drift_check),
        "promotion.settle_drift" => Some(goods::settle_drift),
        "store.last_good" => Some(goods::last_good),
        "store.restore_good" => Some(goods::restore_good),
        "store.keep_good" => Some(goods::keep_good),
        "arena.look" => Some(gate::look),
        "arena.finish_run" => Some(records::arena_finish_run),
        "profiles.verify" => Some(gate::verify_profile),
        "ledger.query_gaps" => Some(ledger::query_gaps),
        "ledger.write_span" => Some(ledger::write_span),
        "ledger.query_trace" => Some(ledger::query_trace),
        "ledger.list_traces" => Some(ledger::list_traces),
        "ledger.session_turns" => Some(ledger::session_turns),
        "ledger.save_turn_snapshot" => Some(ledger::save_turn_snapshot),
        "ledger.get_turn_snapshots" => Some(ledger::get_turn_snapshots),
        "ledger.fork_session" => Some(ledger::fork_session),
        "ledger.append_stream_event" => Some(ledger::append_stream_event),
        "ledger.replay_stream_events" => Some(ledger::replay_stream_events),
        "ledger.outbox_enqueue" => Some(outbox::enqueue),
        "ledger.outbox_pending" => Some(outbox::pending),
        "ledger.outbox_ack" => Some(outbox::ack),
        "ledger.save_handoff" => Some(ledger::save_handoff),
        "ledger.get_latest_handoff" => Some(ledger::get_latest_handoff),
        "ledger.prune_expired" => Some(ledger::prune_expired),
        "ledger.append_entry" => Some(ledger::append_entry),
        "ledger.get_branch" => Some(ledger::get_branch),
        "ledger.session_entries" => Some(ledger::session_entries),
        "ledger.get_entry" => Some(entries::get_entry),
        "ledger.session_search" => Some(entries::session_search),
        "ledger.record_organ" => Some(organs::record_organ),
        "ledger.organ_accounts" => Some(organs::organ_accounts),
        "ledger.pin_organ" => Some(organs::pin_organ),
        "ledger.organ_usage" => Some(organs::organ_usage),
        "tokenizer.tokenize_search" => Some(tokenizer::tokenize_search),
        "flags.set" => Some(records::flags_set),
        "flags.get" => Some(records::flags_get),
        "flags.list" => Some(records::flags_list),
        "cron.list" => Some(cron::cron_list),
        "cron.record_execution" => Some(cron::cron_record_execution),
        "profiles.list" => Some(records::profiles_list),
        "ideas.list" => Some(records::ideas_list),
        "memory.list_probation" => Some(memory::list_probation),
        "memory.index_sync" => Some(memory::index_sync),
        "cron.register" => Some(cron::cron_register),
        "cron.propose" => Some(cron::cron_propose),
        "cron.pause" => Some(cron::cron_pause),
        "cron.resume" => Some(cron::cron_resume),
        "cron.trigger_now" => Some(cron::cron_trigger_now),
        "cron.history" => Some(cron::cron_history),
        "profiles.get" => Some(records::profiles_get),
        "profiles.stage" => Some(records::profiles_stage),
        "memory.get_note" => Some(memory::get_note),
        "memory.graph" => Some(memory::graph),
        "memory.fts_search" => Some(memory::fts_search),
        "memory.approve_probation" => Some(memory::approve_probation),
        "memory.reject_probation" => Some(memory::reject_probation),
        "arena.register_experiment" => Some(records::arena_register_experiment),
        "arena.record_run" => Some(records::arena_record_run),
        "arena.record_result" => Some(records::arena_record_result),
        "arena.report" => Some(records::arena_report),
        "arena.list_runs" => Some(records::arena_list_runs),
        "arena.get_run" => Some(records::arena_get_run),
        "ideas.add" => Some(records::ideas_add),
        "ideas.resolve" => Some(records::ideas_resolve),
        "kernel.ping" => Some(kernel::ping),
        "kernel.version" => Some(kernel::version),
        "kernel.health" => Some(kernel::health),
        "kernel.shutdown" => Some(kernel::shutdown),
        "kernel.resource_status" => Some(kernel::resource_status),
        "kernel.away_mode_set" => Some(guards_machine::away_mode_set),
        "kernel.away_mode_status" => Some(guards_machine::away_mode_status),
        "trust.check_permission" => Some(trust::check_permission),
        "trust.check_ring0_path" => Some(trust::check_ring0_path),
        "trust.run_sandboxed" => Some(trust_run::run_sandboxed),
        "trust.kill_sandbox" => Some(trust_run::kill_sandbox),
        "trust.run_place" => Some(place_run::run_place),
        "trust.place_add" => Some(place_list::place_add),
        "trust.place_list" => Some(place_list::place_list),
        "trust.place_remove" => Some(place_list::place_remove),
        "run.renew_token" => Some(run::renew_token),
        "jobs.start" => Some(jobs::start),
        "jobs.list" => Some(jobs::list),
        "jobs.read" => Some(jobs::read),
        "jobs.stop" => Some(jobs::stop),
        "trust.secret_status" => Some(trust::secret_status),
        "trust.secret_set" => Some(trust::secret_set),
        "trust.secret_command" => Some(trust::secret_command),
        "mcp.sign_in" => Some(tool_servers::sign_in),
        "mcp.sign_out" => Some(tool_servers::sign_out),
        "mcp.sign_ins" => Some(tool_servers::sign_ins),
        "mcp.open_request" => Some(tool_servers::open_request),
        "mcp.open_program" => Some(tool_programs::open_program),
        "mcp.read_answer" => Some(tool_servers::read_answer),
        "trust.secret_delete" => Some(trust::secret_delete),
        "trust.webhook_verify" => Some(trust::webhook_verify),
        "trust.redact" => Some(trust::redact),
        "trust.redact_many" => Some(trust::redact_many),
        "trust.run_part" => Some(part_run::run_part),
        "trust.approval_create" => Some(trust_approvals::approval_create),
        "trust.review_allow" => Some(trust_approvals::review_allow),
        "trust.approval_list" => Some(trust_approvals::approval_list),
        "trust.approval_resolve" => Some(trust_approvals::approval_resolve),
        "trust.approval_use" => Some(file_questions::approval_use),
        "trust.device_pair" => Some(trust_approvals::device_pair),
        "trust.device_verify" => Some(trust_approvals::device_verify),
        "trust.device_list" => Some(trust_approvals::device_list),
        "trust.device_revoke" => Some(trust_approvals::device_revoke),
        "route.record" => Some(route::record),
        "route.list" => Some(route::list),
        "route.outcomes" => Some(route::outcomes),
        "guards.acquire_lock" => Some(guards::acquire_lock),
        "guards.release_lock" => Some(guards::release_lock),
        "guards.lock_holder" => Some(guards::lock_holder),
        "guards.check_budget" => Some(guards::check_budget),
        "guards.owner_budget" => Some(guards::owner_budget),
        "guards.reserve" => Some(guards::reserve),
        "guards.settle" => Some(guards::settle),
        "guards.killswitch_status" => Some(guards::killswitch_status),
        "guards.set_killswitch" => Some(guards::set_killswitch),
        "guards.set_autopromote" => Some(guards::set_autopromote),
        "run.submit" => Some(run::submit),
        "run.get" => Some(run::get),
        "run.cancel" => Some(run::cancel),
        "run.resume" => Some(run::resume),
        "run.list" => Some(run::list),
        "run.receipt" => Some(run::receipt),
        "run.review" => Some(run::review),
        "run.reconcile" => Some(run::reconcile),
        "run.events" => Some(run::events),
        "run.append_event" => Some(work::append_event),
        "run.dispatch_effect" => Some(work::dispatch_effect),
        "run.settle_effect" => Some(work::settle_effect),
        "run.finish" => Some(work::finish),
        "run.take_over" => Some(work::take_over),
        "run.close" => Some(work::close),
        "store.put_blob" => Some(store::put_blob),
        "store.get_blob" => Some(store::get_blob),
        "store.list_artifacts" => Some(artifacts::list_artifacts),
        "store.list_organs" => Some(artifacts::list_organs),
        "store.get_manifest" => Some(artifacts::get_manifest),
        "store.stage_candidate" => Some(artifacts::stage_candidate),
        "store.approve_and_promote" => Some(rollout::approve_and_promote),
        "store.rollback" => Some(artifacts::rollback),
        "store.check_drift" => Some(artifacts::check_drift),
        "store.archive_organ" => Some(artifacts::archive_organ),
        "store.disable_organ" => Some(artifacts::disable_organ),
        "store.enable_organ" => Some(artifacts::enable_organ),
        "store.restore_organ" => Some(artifacts::restore_organ),
        "tokenizer.count" => Some(token_count::count),
        "tokenizer.compress_tool_output" => Some(token_count::compress_tool_output),
        "tokenizer.calibrate_drift" => Some(token_count::calibrate_drift),
        "tokenizer.discover_local" => Some(token_count::discover_local),
        "tokenizer.list_profiles" => Some(token_count::list_profiles),
        "tokenizer.weigh_request" => Some(token_count::weigh_request),
        "trace.export_preview" => Some(trace::export_preview),
        "trace.export_run" => Some(trace::export_run),
        "ledger.session_create" => Some(ledger::session_create),
        "ledger.session_get" => Some(ledger::session_get),
        "ledger.session_list" => Some(ledger::session_list),
        _ => None,
    }
}

/// The value of a required string parameter that is an ID (the schema `Id`). Any other value is a
/// parameter error with the path of the field.
pub fn id_param<'a>(params: &'a Value, key: &str) -> Result<&'a str, KernelError> {
    let value = params.get(key).ok_or_else(|| {
        KernelError::params(&ContractError::new(
            Code::SchemaRequired,
            format!("/{key}"),
            format!("{key} is missing"),
        ))
    })?;
    validate("Id", value).map_err(|error| KernelError::params(&error))?;
    value.as_str().ok_or_else(KernelError::internal)
}

/// Refuses a parameter that the method does not have, so that a typo never does nothing silently.
pub fn only_keys(params: &Value, allowed: &[&str]) -> Result<(), KernelError> {
    let Some(object) = params.as_object() else {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "the parameters must be an object",
        )));
    };
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(KernelError::params(&ContractError::new(
                Code::SchemaUnknownField,
                format!("/{key}"),
                format!("{key} is not a parameter of this method"),
            )));
        }
    }
    Ok(())
}

/// Tells `null` from a member that was left out.
pub fn given<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

/// Decodes the parameters of a method into the ledger's own input type. A key that the type does not have
/// is refused, as `only_keys` refuses it, so that a misspelt field never does nothing silently.
pub fn decode<T: DeserializeOwned + Serialize>(params: &Value) -> Result<T, KernelError> {
    let request: T = serde_json::from_value(params.clone()).map_err(|_| {
        KernelError::params(&ContractError::new(
            Code::SchemaType,
            "",
            "the parameters do not have the shape of this method",
        ))
    })?;
    let shape = serde_json::to_value(&request).map_err(|_| KernelError::internal())?;
    if let (Some(given), Some(known)) = (params.as_object(), shape.as_object())
        && let Some(key) = given.keys().find(|key| !known.contains_key(key.as_str()))
    {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaUnknownField,
            format!("/{key}"),
            format!("{key} is not a parameter of this method"),
        )));
    }
    Ok(request)
}

/// Decodes the parameters, runs one ledger call on them, and answers with what the ledger returns.
pub fn ledger_call<T, R>(
    context: &Context<'_>,
    params: &Value,
    call: impl FnOnce(&Ledger, T) -> harness_ledger::Result<R>,
) -> Result<Value, KernelError>
where
    T: DeserializeOwned + Serialize,
    R: Serialize,
{
    let request: T = decode(params)?;
    let answer = call(context.app.ledger.as_ref(), request).map_err(KernelError::from)?;
    serde_json::to_value(&answer).map_err(|_| KernelError::internal())
}
