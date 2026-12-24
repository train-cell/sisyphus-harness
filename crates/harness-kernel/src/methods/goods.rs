//! `promotion.drift_check`, `promotion.settle_drift`, `store.last_good`, `store.restore_good`, `store.keep_good`, `ability.brake` and
//! `ability.release_brake`: the last good state, the way back to it, and the brake (plan §10.4, Appendix J4).

use super::{Context, command_key, decode, only_keys, write};
use crate::ability::Policy;
use crate::errors::KernelError;
use crate::rollout::{live_items, when};
use crate::{gate, goods as back};
use harness_ledger::LedgerError;
use harness_ledger::evolution::brake;
use harness_ledger::evolution::goods::{self, Reason, Why, digest_of};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::PoisonError;

/// `promotion.drift_check`: whether the live versions have to be compared with the last good state now, and what both are.
pub fn drift_check(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let live = live_items(app)?;
    let standing = goods::standing(&app.ledger, &when(gate::rules()?))?;
    let (state, since, due) = standing.map_or((None, None, None), |(state, since, due)| {
        (Some(state), Some(since), due)
    });
    Ok(json!({
        "state": state,
        "since": since,
        "due": due,
        "live": live,
        "live_sha256": digest_of(&live),
    }))
}

#[derive(Deserialize, Serialize)]
struct SettleRequest {
    experiment_id: String,
    state_id: String,
    /// The live versions that the runs were made with, as `promotion.drift_check` gave it.
    live_sha256: String,
}

/// `promotion.settle_drift`: the gate reads the runs that compare the live versions with the last good state. Not worse: they are the new
/// good state. Worse: everything since goes back together. Neither: nothing changes, and no change goes on by itself until it is known.
pub fn settle_drift(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const NAME: &str = "promotion.settle_drift";
    let ask: SettleRequest = decode(params)?;
    let app = context.app;
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if let Some(command_id) = context.command_id.as_deref()
        && let Some(answer) = app
            .ledger
            .command_replay(&command_key(context, NAME, params, command_id), params)?
    {
        return Ok(answer);
    }
    let state = back::seen(app, &ask.state_id)?;
    let live = live_items(app)?;
    if digest_of(&live) != ask.live_sha256 {
        return Err(LedgerError::StaleBase.into());
    }
    let verdict = gate::compare_states(app, &ask.experiment_id, &state.items, &live)?;
    let mut answer = json!({"verdict": verdict, "state": state, "restore": Value::Null});
    if verdict == "worse" {
        answer["restore"] = back::restore(app, &state, Reason::DriftCheck)?;
    }
    write(context, NAME, params, |ledger, tx, _: Value| {
        if verdict == "fine" {
            let experiment = Some(ask.experiment_id.as_str());
            let state = goods::keep_in(ledger, tx, Why::DriftCheck, &live, experiment)?;
            answer["state"] = json!(state);
        }
        Ok(answer)
    })
}

/// `store.last_good`: the last good state, and what `store.restore_good` would move back now. It works with every switch off.
pub fn last_good(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let live_sha256 = digest_of(&live_items(app)?);
    let Some((state, since, due)) = goods::standing(&app.ledger, &when(gate::rules()?))? else {
        return Ok(json!({
            "state": null, "since": null, "due": null, "back": null, "live_sha256": live_sha256,
        }));
    };
    let back = back::preview(app, &state)?;
    Ok(json!({
        "state": state, "since": since, "due": due, "back": back, "live_sha256": live_sha256,
    }))
}

#[derive(Deserialize, Serialize)]
struct StateRef {
    state_id: String,
}

/// `store.restore_good`: every part as it was in the last good state, in one step. It needs no model and no switch. A file that a person
/// has edited stays and is named.
pub fn restore_good(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const NAME: &str = "store.restore_good";
    let ask: StateRef = decode(params)?;
    let app = context.app;
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if let Some(command_id) = context.command_id.as_deref()
        && let Some(answer) = app
            .ledger
            .command_replay(&command_key(context, NAME, params, command_id), params)?
    {
        return Ok(answer);
    }
    let state = back::seen(app, &ask.state_id)?;
    let done = back::restore(app, &state, Reason::Owner)?;
    write(context, NAME, params, |_, _, _: Value| Ok(done))
}

#[derive(Deserialize, Serialize)]
struct LiveRef {
    /// The live versions that the owner has seen, as `store.last_good` gave it.
    live_sha256: String,
}

/// `store.keep_good`: the owner says that what is live now is good. Nobody else can.
pub fn keep_good(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let app = context.app;
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let live = live_items(app)?;
    write(
        context,
        "store.keep_good",
        params,
        |ledger, tx, ask: LiveRef| {
            if digest_of(&live) != ask.live_sha256 {
                return Err(LedgerError::StaleBase);
            }
            let state = goods::keep_in(ledger, tx, Why::Owner, &live, None)?;
            Ok(json!(state))
        },
    )
}

/// `ability.brake`: how many changes have failed one after the other, of everybody and of each model, and where the brake holds.
pub fn brake_now(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let ledger = &context.app.ledger;
    let most = Policy::built_in().map(|policy| &policy.in_a_row);
    let row = |failed: &brake::Row, most: Option<u32>| {
        json!({
            "failed": failed.failed,
            "candidates": failed.candidates,
            "holds": most.is_none_or(|most| failed.failed >= most),
        })
    };
    let models: Vec<Value> = brake::of_models(ledger)?
        .iter()
        .map(|(provider_id, model_id, failed)| {
            json!({
                "provider_id": provider_id,
                "model_id": model_id,
                "row": row(failed, most.map(|most| most.model)),
            })
        })
        .collect();
    let everybody = brake::failures(ledger, None)?;
    Ok(json!({"everybody": row(&everybody, most.map(|most| most.all)), "models": models}))
}

#[derive(Deserialize, Serialize)]
struct ReleaseRequest {
    /// Without a model it is the brake of everybody.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<NamedModel>,
}

#[derive(Deserialize, Serialize)]
struct NamedModel {
    provider_id: String,
    model_id: String,
}

/// `ability.release_brake`: the owner has looked and lets a model go on, or everybody. What has failed up to now no longer counts.
pub fn release_brake(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "ability.release_brake",
        params,
        |ledger, tx, ask: ReleaseRequest| {
            let model = ask
                .model
                .as_ref()
                .map(|model| (model.provider_id.as_str(), model.model_id.as_str()));
            brake::release_in(ledger, tx, model, brake::Why::Owner)?;
            Ok(json!({"released": true}))
        },
    )
}
