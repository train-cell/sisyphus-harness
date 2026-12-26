//! Acts on something outside the ledger that belongs to no artifact: a switch, a secret, an approval. `act` of the parent module
//! does the same for the store.

use super::{Context, command_key};
use crate::errors::KernelError;
use harness_ledger::Space;
use harness_ledger::commands::Begun;
use serde_json::Value;

/// An act that is done once for its command. The intent is written first, so a kernel that dies in between knows at its next
/// start that the act may have happened (`crate::intents`). `decision` is what that start needs to judge.
pub fn once(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    decision: impl FnOnce() -> Result<Value, KernelError>,
    act: impl FnOnce() -> Result<Value, KernelError>,
) -> Result<Value, KernelError> {
    once_with(Space::Normal, context, method, params, decision, act)
}

/// `once`, with the space that its intent may use on low disk (decision 0002, "Low disk"). What the act itself writes says so by itself.
pub fn once_with(
    space: Space,
    context: &Context<'_>,
    method: &str,
    params: &Value,
    decision: impl FnOnce() -> Result<Value, KernelError>,
    act: impl FnOnce() -> Result<Value, KernelError>,
) -> Result<Value, KernelError> {
    let app = context.app;
    let _one_at_a_time = app.trust.one_act();
    let Some(command_id) = context.command_id.as_deref() else {
        return act();
    };
    let key = command_key(context, method, params, command_id);
    // Nothing acts now, so an open intent of these methods is one whose last write failed.
    crate::intents::recover_guarded(&app.home, &app.ledger).map_err(|_| KernelError::internal())?;
    if let Some(answer) = app.ledger.command_replay(&key, params)? {
        return Ok(answer);
    }
    let decision = decision()?;
    if let Begun::Replayed(answer) = app.ledger.command_begin(space, &key, params, &decision)? {
        return Ok(answer);
    }
    crate::fault::point("kernel.guarded_intent.after_intent");
    match act() {
        Ok(answer) => {
            crate::fault::point("kernel.guarded_intent.after_act");
            app.ledger.command_finish(&key, &answer)?;
            Ok(answer)
        }
        Err(error) => {
            // When the intent cannot be removed, the next such command or the next start decides it.
            if let Err(abort) = app.ledger.command_abort(&key) {
                let text = format!("command intent left open: {}", abort.code());
                crate::logs::line(&app.home, &text);
            }
            Err(error)
        }
    }
}

/// An act that stops something. It is done first and written down afterwards, so a full disk or a locked ledger stops nobody from
/// stopping. A repeat of a command that is written down changes nothing: something may have been started again since.
pub fn at_once(
    context: &Context<'_>,
    method: &str,
    params: &Value,
    act: impl FnOnce() -> Result<Value, KernelError>,
) -> Result<Value, KernelError> {
    let Some(command_id) = context.command_id.as_deref() else {
        return act();
    };
    let app = context.app;
    let key = command_key(context, method, params, command_id);
    match app.ledger.command_replay(&key, params) {
        Ok(Some(answer)) => return Ok(answer),
        Err(error @ harness_ledger::LedgerError::CommandConflict) => return Err(error.into()),
        Ok(None) | Err(_) => {}
    }
    let answer = act()?;
    let kept = app
        .ledger
        .command_with::<Value, _>(Space::Reserve, &key, params, |_| Ok(answer.clone()));
    if let Err(error) = kept {
        let text = format!(
            "{method} was done and could not be written down: {}",
            error.code()
        );
        crate::logs::line(&app.home, &text);
    }
    Ok(answer)
}
