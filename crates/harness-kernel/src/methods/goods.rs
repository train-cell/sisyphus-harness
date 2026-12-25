//! `promotion.drift_check`, `promotion.settle_drift`, `store.last_good`, `store.restore_good`, `store.keep_good`, `ability.brake` and
//! `ability.release_brake`: the last good state, the way back to it, and the brake (plan §10.4, Appendix J4).

use super::{Context, command_key, decode, only_keys, write, write_with};
use crate::ability::Policy;
use crate::app::App;
use crate::errors::KernelError;
use crate::rollout::{live_items, readable_items, when};
use crate::{gate, goods as back};
use harness_ledger::evolution::brake;
use harness_ledger::evolution::goods::{
    self, Compared, GoodState, Items, Reason, Verdict, Why, digest_of,
};
use harness_ledger::{LedgerError, Space};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::PoisonError;

/// `promotion.drift_check`: whether the live versions have to be compared with the last good state now, and what both are.
pub fn drift_check(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &[])?;
    let app = context.app;
    let live = live_items(app)?;
    let live_sha256 = digest_of(&live);
    let standing = goods::standing(&app.ledger, &when(gate::rules()?))?;
    let (state, since, due) = standing.map_or((None, None, None), |(state, since, due)| {
        (Some(state), Some(since), due)
    });
    let compared = compared(app, state.as_ref(), &live_sha256)?;
    Ok(json!({
        "state": state, "since": since, "due": due, "compared": compared, "live": live, "live_sha256": live_sha256,
    }))
}

/// What a comparison of these two states has shown already.
fn compared(
    app: &App,
    state: Option<&GoodState>,
    live_sha256: &str,
) -> Result<Option<Compared>, KernelError> {
    let Some(state) = state else {
        return Ok(None);
    };
    Ok(goods::compared(&app.ledger, &state.state_id, live_sha256)?)
}

#[derive(Deserialize, Serialize)]
struct SettleRequest {
    experiment_id: String,
    state_id: String,
    /// The live versions that the runs were made with, as `promotion.drift_check` gave it.
    live_sha256: String,
}

/// `promotion.settle_drift`: the gate reads the runs that compare the live versions with the last good state. Not worse: they are the new
/// good state. Worse: everything since goes back together. Neither: nothing changes, and no change goes on by itself until the owner has said
/// something or other versions are live. The first answer about the same two states is the only one.
pub fn settle_drift(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const NAME: &str = "promotion.settle_drift";
    let ask: SettleRequest = decode(params)?;
    let app = context.app;
    let known = || -> Result<Option<Value>, KernelError> {
        let Some(command_id) = context.command_id.as_deref() else {
            return Ok(None);
        };
        let key = command_key(context, NAME, params, command_id);
        Ok(app.ledger.command_replay(&key, params)?)
    };
    let both_states = || -> Result<(GoodState, Items), KernelError> {
        let state = back::seen(app, &ask.state_id)?;
        let live = live_items(app)?;
        if digest_of(&live) != ask.live_sha256 {
            return Err(LedgerError::StaleBase.into());
        }
        Ok((state, live))
    };
    if let Some(answer) = known()? {
        return Ok(answer);
    }
    let (state, live) = both_states()?;
    // The gate reads many runs, and that can take minutes. Whoever wants to take a change back meanwhile does not wait for it.
    let fresh = match compared(app, Some(&state), &ask.live_sha256)? {
        Some(_) => None,
        None => {
            crate::fault::point("kernel.settle_drift.before_compare");
            let found = gate::compare_states(app, &ask.experiment_id, &state, &live)?;
            Some(found)
        }
    };
    crate::fault::point("kernel.settle_drift.before_act");
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    // Everything can be another one by now, and then the comparison says nothing about it.
    if let Some(answer) = known()? {
        return Ok(answer);
    }
    let (state, live) = both_states()?;
    let found = compared(app, Some(&state), &ask.live_sha256)?;
    let is_known = found.is_some();
    let found = found
        .or(fresh)
        .ok_or_else(|| LedgerError::Internal("a comparison that was there is gone".into()))?;
    // Going back works on a full disk too, and staying does not need to.
    let space = if found.verdict == Verdict::Worse {
        Space::Reserve
    } else {
        Space::Normal
    };
    if !is_known {
        app.ledger.write_with(space, |tx| {
            let id = &state.state_id;
            goods::note_compared_in(&app.ledger, tx, id, &ask.live_sha256, &found)
        })?;
    }
    let mut answer = json!({"compared": found, "state": state, "restore": Value::Null});
    if found.verdict == Verdict::Worse {
        answer["restore"] = back::restore(app, &state, Reason::DriftCheck)?;
    }
    write_with(space, context, NAME, params, |ledger, tx, _: Value| {
        if found.verdict == Verdict::Fine {
            let experiment = Some(found.experiment_id.as_str());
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
    let live_sha256 = digest_of(&readable_items(app)?.0);
    let Some((state, since, due)) = goods::standing(&app.ledger, &when(gate::rules()?))? else {
        return Ok(json!({
            "state": null, "since": null, "due": null, "compared": null, "back": null, "live_sha256": live_sha256,
        }));
    };
    let back = back::preview(app, &state)?;
    let compared = compared(app, Some(&state), &live_sha256)?;
    Ok(json!({
        "state": state, "since": since, "due": due, "compared": compared, "back": back, "live_sha256": live_sha256,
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
    write_with(Space::Reserve, context, NAME, params, |_, _, _: Value| {
        Ok(done)
    })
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
    #[serde(default)]
    model: Option<NamedModel>,
}

#[derive(Deserialize, Serialize)]
struct NamedModel {
    provider_id: String,
    model_id: String,
}

/// `ability.release_brake`: the owner has looked and lets a model go on, or everybody. What has failed up to now no longer counts. The answer
/// says whether anybody was held. A model that is held for itself stays so when everybody may go on.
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
            let most = Policy::built_in().map(|policy| match model {
                None => policy.in_a_row.all,
                Some(_) => policy.in_a_row.model,
            });
            let before = brake::release_in(ledger, tx, model, brake::Why::Owner)?;
            Ok(json!({"released": most.is_none_or(|most| before.failed >= most)}))
        },
    )
}
