//! `ability.record_hardware` and `ability.hardware` (plan Appendix J1): what this computer can do, as it was measured.
//! `ability.exam_plan`, `ability.begin_exam`, `ability.next_exercise`, `ability.judge` and `ability.end_exam` (Appendix J2): the
//! measurement of a model, held by the kernel. `ability.level` and `ability.lower` (J3): what it may do with the result.

use super::{Context, decode, id_param, only_keys, write};
use crate::ability::{Policy, braked, judge};
use crate::errors::KernelError;
use crate::exam::{self, Again};
use crate::room;
use harness_guards::at_once::Machine;
use harness_ledger::ability::{ModelRef, Standing};
use harness_ledger::evolution::brake;
use harness_ledger::{LedgerError, ability, hardware};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The longest reason that an owner can give, in letters.
const LONGEST_REASON: usize = 500;

/// `ability.record_hardware`: keeps a measurement of this computer. One of another computer, or of another version of its system,
/// says nothing about this one, so it is refused.
pub fn record_hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    harness_protocol::validate("HardwareProfile", params)
        .map_err(|error| KernelError::params(&error))?;
    let reading = context.app.guards.reading();
    if let Some(name) = room::differences(params, &reading).first() {
        return Err(KernelError::contract_rule(
            &format!("/machine/{name}"),
            "this was not measured on this computer with this system",
        ));
    }
    // The other limits are lowered when they are used. This one is only shown, so a number that cannot be true is refused here, and so is
    // each one while nobody knows how much memory there is.
    let model = params["limits"]["local_model_bytes"].as_u64();
    let most = Machine::of(&reading).most_model_bytes();
    if model.is_some_and(|model| most.is_none_or(|most| model > most)) {
        return Err(KernelError::contract_rule(
            "/limits/local_model_bytes",
            "this computer cannot hold a model of this size",
        ));
    }
    write(
        context,
        "ability.record_hardware",
        params,
        |ledger, tx, profile: Value| {
            let recorded = hardware::record_in(ledger, tx, &profile)?;
            serde_json::to_value(recorded).map_err(|error| LedgerError::Internal(error.to_string()))
        },
    )
}

/// `ability.hardware`: the newest measurement with its age, or null, the limits that follow from it, and how much of them there is room for
/// now. A measurement that does not read is named, and the numbers are careful then.
pub fn hardware(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let (newest, is_damaged) = match hardware::newest(&app.ledger) {
        Ok(newest) => (newest, false),
        Err(LedgerError::Corrupt(_)) => (None, true),
        Err(error) => return Err(error.into()),
    };
    let reading = app.guards.reading();
    let limits = room::limits(newest.as_ref(), &reading)?;
    let at_once = room::with(app, newest.as_ref())?;
    let shown = newest.map(|newest| {
        json!({
            "age_seconds": newest.age_seconds(app.ledger.now_ms()),
            "changed": room::differences(&newest.profile, &reading),
            "recorded_at": newest.recorded_at,
            "profile": newest.profile,
        })
    });
    Ok(json!({
        "newest": shown,
        "is_damaged": is_damaged,
        "limits": limits,
        "at_once": at_once,
    }))
}

/// `ability.exam_plan`: what a measurement would ask, after a look whether work can be judged here at all.
pub fn exam_plan(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    exam::plan(context.app)
}

/// `ability.begin_exam`: begins the measurement of a model. From here on the model has no level until it has its result.
pub fn begin_exam(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    harness_protocol::validate("AbilityModel", params)
        .map_err(|error| KernelError::params(&error))?;
    let app = context.app;
    app.exams.begin(app, context.connection, decode(params)?)
}

#[derive(Deserialize, Serialize)]
struct NextAsk {
    exam_id: String,
    #[serde(default)]
    again: Option<Again>,
}

/// `ability.next_exercise`: the exercise that comes now. The kernel chooses it.
pub fn next_exercise(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: NextAsk = decode(params)?;
    let app = context.app;
    let again = ask.again.as_ref();
    app.exams.next(app, context.connection, &ask.exam_id, again)
}

#[derive(Deserialize, Serialize)]
struct JudgeAsk {
    exam_id: String,
    run_id: String,
}

/// `ability.judge`: has the work of a run judged. The caller names the run, and says nothing about how it went.
pub fn judge_run(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: JudgeAsk = decode(params)?;
    let app = context.app;
    app.exams
        .judge(app, context.connection, &ask.exam_id, &ask.run_id)
}

/// `ability.end_exam`: writes the result. A level is not in it.
pub fn end_exam(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["exam_id", "speed"])?;
    let speed = &params["speed"];
    harness_protocol::validate("AbilitySpeed", speed)
        .map_err(|error| KernelError::params(&error))?;
    let exam_id = id_param(params, "exam_id")?;
    let app = context.app;
    let recorded = app.exams.end(app, context.connection, exam_id, speed)?;
    serde_json::to_value(recorded).map_err(|error| LedgerError::Internal(error.to_string()).into())
}

/// One exact model, as its provider and its receipt name it.
#[derive(Deserialize, Serialize)]
struct ModelAsk {
    provider_id: String,
    model_id: String,
    version: String,
    #[serde(default)]
    quantization: Option<String>,
}

/// `ability.level`: what a model may change in the harness now, and why. It is worked out for each question and stored nowhere.
pub fn level(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: ModelAsk = decode(params)?;
    let model = ModelRef {
        provider_id: &ask.provider_id,
        model_id: &ask.model_id,
        version: &ask.version,
        quantization: ask.quantization.as_deref(),
    };
    let ledger = &context.app.ledger;
    let standing = ability::standing(ledger, &model);
    let failed = brake::failures(ledger, Some((model.provider_id, model.model_id)))?;
    Ok(told(standing, failed, ledger.now_ms())?)
}

#[derive(Deserialize, Serialize)]
struct LowerAsk {
    provider_id: String,
    model_id: String,
    version: String,
    #[serde(default)]
    quantization: Option<String>,
    level: u8,
    reason: String,
}

/// `ability.lower`: the owner gives a model less than its measurement does. Nobody can give it more.
pub fn lower(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let reason = params["reason"].as_str().unwrap_or_default();
    if reason.trim().is_empty() || reason.chars().count() > LONGEST_REASON {
        return Err(KernelError::contract_rule(
            "/reason",
            "a reason has between 1 and 500 letters",
        ));
    }
    write(
        context,
        "ability.lower",
        params,
        |ledger, tx, ask: LowerAsk| {
            let model = ModelRef {
                provider_id: &ask.provider_id,
                model_id: &ask.model_id,
                version: &ask.version,
                quantization: ask.quantization.as_deref(),
            };
            let now_ms = ledger.now_ms();
            let before = ability::standing_in(tx, &model)?;
            let has = judge(Policy::built_in(), &before, now_ms).level;
            if ask.level >= has {
                return Err(LedgerError::ContractRule {
                    path: "/level".into(),
                    message: format!("the model has level {has} now, and this can only go down"),
                });
            }
            ability::lower_in(ledger, tx, &model, ask.level, &ask.reason)?;
            let failed = brake::in_a_row(tx, Some((model.provider_id, model.model_id)))?;
            told(ability::standing_in(tx, &model), failed, now_ms)
        },
    )
}

/// The answer about a model, from its measurement and from the changes that it has failed with.
fn told(
    standing: harness_ledger::Result<Standing>,
    failed: brake::Row,
    now_ms: i64,
) -> harness_ledger::Result<Value> {
    let newest = match &standing {
        Ok(Standing::Measured(newest)) => json!({
            "age_seconds": newest.age_seconds(now_ms),
            "lowered": newest.lowered,
            "receipt": newest.receipt,
            "recorded_at": newest.recorded_at,
        }),
        _ => Value::Null,
    };
    let judged = braked(standing, &failed, now_ms)?;
    Ok(json!({
        "level": judged.level,
        "reason": judged.reason,
        "text": judged.reason.text(),
        "held_by": judged.held_by,
        "evidence": judged.evidence,
        "failed_in_a_row": failed.candidates,
        "newest": newest,
        "rules": Policy::built_in(),
    }))
}
