//! `promotion.check_part`, `promotion.evaluate`, `promotion.decision`, `promotion.ask_critic`, `arena.look` and `profiles.verify`: whether a change may go on
//! (plan §8.1, §10.3, §11.4, H11). Each names what it is about. None of them takes a verdict.

use super::{Context, command_key, decode, write};
use crate::errors::KernelError;
use crate::{gate, kit, word};
use harness_guards::killswitch::Part;
use harness_ledger::arena::Split;
use harness_ledger::evolution::candidates::{CandidateRecord, Mode};
use harness_ledger::evolution::conformance;
use harness_ledger::evolution::gate as kept;
use harness_ledger::{LedgerError, profiles};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Nothing goes on with a change while the owner has switched changes of its kind off.
fn check_switch(context: &Context<'_>, candidate: &CandidateRecord) -> Result<(), KernelError> {
    let part = if candidate.mode == Mode::OrganicGrowth {
        Part::Growth
    } else {
        Part::Evolution
    };
    Ok(context.app.guards.kill_switch.allows(part)?)
}

#[derive(Deserialize, Serialize)]
struct EvaluateRequest {
    candidate_id: String,
    experiment_id: String,
    /// Nobody will do more for this trial. What is still open then stays undecided.
    #[serde(default)]
    is_last: bool,
}

/// `promotion.evaluate`: the gate looks at everything that there is about a candidate, and its word is written down.
pub fn evaluate(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const NAME: &str = "promotion.evaluate";
    let ask: EvaluateRequest = decode(params)?;
    let ledger = &context.app.ledger;
    // The gate reads for a while, and a repeat does not need that.
    if let Some(command_id) = context.command_id.as_deref()
        && let Some(answer) =
            ledger.command_replay(&command_key(context, NAME, params, command_id), params)?
    {
        return Ok(answer);
    }
    let before = kept::known(ledger, &ask.candidate_id, &ask.experiment_id)?;
    check_switch(context, &before.proposal.candidate)?;
    let decision = gate::decide(context.app, &before, &ask.experiment_id)?;
    let approvals = context.app.trust.approvals()?;
    write(context, NAME, params, |ledger, tx, ask: EvaluateRequest| {
        // What has changed since the gate looked, it has not seen.
        if kept::known_on(tx, &ask.candidate_id, &ask.experiment_id)? != before {
            return Err(LedgerError::StaleBase);
        }
        let proposal = word::write_in(ledger, tx, &approvals, &decision, ask.is_last)?;
        Ok(json!({"decision": decision, "proposal": proposal}))
    })
}

#[derive(Deserialize, Serialize)]
struct CandidateRef {
    candidate_id: String,
}

/// `promotion.check_part`: the kernel starts the kit for plugins on the version of a candidate and writes the receipt that the gate reads.
pub fn check_part(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    const NAME: &str = "promotion.check_part";
    let ask: CandidateRef = decode(params)?;
    let ledger = &context.app.ledger;
    // The kit works for a while, and a repeat does not need that.
    if let Some(command_id) = context.command_id.as_deref()
        && let Some(answer) =
            ledger.command_replay(&command_key(context, NAME, params, command_id), params)?
    {
        return Ok(answer);
    }
    // The word of the gate stands on the receipt of that moment, so that one is the answer from then on. A person merges a change of the
    // program because of it, so it has to be a word that this kernel has written.
    if let Some(receipt) = conformance::accepted(ledger, &ask.candidate_id)? {
        word::check(context.app, &ask.candidate_id)?;
        return Ok(receipt);
    }
    let candidate = conformance::waiting(ledger, &ask.candidate_id)?.candidate;
    check_switch(context, &candidate)?;
    let receipt = kit::check(context.app, &candidate, context.is_gone)?;
    write(context, NAME, params, |ledger, tx, _: CandidateRef| {
        // It looks again whether the gate still waits for this version.
        conformance::note_in(ledger, tx, &receipt)?;
        Ok(receipt)
    })
}

/// `promotion.decision`: the newest word of the gate about a candidate, with every check, or null.
pub fn decision(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: CandidateRef = decode(params)?;
    Ok(json!(kept::latest(&context.app.ledger, &ask.candidate_id)?))
}

#[derive(Deserialize, Serialize)]
struct TrialRef {
    candidate_id: String,
    experiment_id: String,
}

/// `promotion.ask_critic`: what the critic is asked about a candidate, word for word. The kernel draws which of the two versions is called
/// A, and does not say it.
pub fn ask_critic(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: TrialRef = decode(params)?;
    let app = context.app;
    let known = kept::known(&app.ledger, &ask.candidate_id, &ask.experiment_id)?;
    check_switch(context, &known.proposal.candidate)?;
    let new_is = known
        .asked
        .as_ref()
        .map_or_else(|| gate::drawn().to_owned(), |asked| asked.new_is.clone());
    let goal = gate::question(app, &known, &ask.experiment_id, &new_is)?;
    write(
        context,
        "promotion.ask_critic",
        params,
        |ledger, tx, ask: TrialRef| {
            kept::ask_critic_in(
                ledger,
                tx,
                &ask.candidate_id,
                &ask.experiment_id,
                &new_is,
                &goal,
            )?;
            Ok(json!({"goal": goal}))
        },
    )
}

#[derive(Deserialize, Serialize)]
struct LookRequest {
    candidate_id: String,
    experiment_id: String,
    split: Split,
    /// The batch of tasks.
    suite_sha256: String,
}

/// `arena.look`: counts a look of a candidate at tasks that nobody has seen, before it happens. It is refused as long as something cheaper
/// is open, and when the version or the batch had its looks, in whatever trial.
pub fn look(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: LookRequest = decode(params)?;
    let candidate =
        harness_ledger::evolution::candidates::get(&context.app.ledger, &ask.candidate_id)?;
    check_switch(context, &candidate)?;
    let rules = gate::rules()?;
    let allowance = match ask.split {
        Split::PrivateValidation => rules.private,
        Split::SealedConfirmation => rules.sealed,
    };
    write(
        context,
        "arena.look",
        params,
        |ledger, tx, ask: LookRequest| {
            let look = kept::look_for_in(
                ledger,
                tx,
                &ask.candidate_id,
                &ask.experiment_id,
                ask.split,
                &ask.suite_sha256,
                allowance,
            )?;
            serde_json::to_value(look)
                .map_err(|_| LedgerError::Internal("a look does not serialize".into()))
        },
    )
}

#[derive(Deserialize, Serialize)]
struct VerifyRequest {
    profile_id: String,
    /// The change that has brought this profile, and that the gate has accepted.
    candidate_id: String,
}

/// `profiles.verify`: a profile is verified when the gate has accepted a change that holds exactly this profile (plan §8.1).
pub fn verify_profile(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: VerifyRequest = decode(params)?;
    let ledger = &context.app.ledger;
    let refused = |message: &str| KernelError::new(-32002, "ERR_PROFILE_UNPROVEN", message);
    word::check(context.app, &ask.candidate_id)?;
    let decision = kept::latest(ledger, &ask.candidate_id)?
        .filter(|decision| decision["decision"] == "accept")
        .ok_or_else(|| refused("the gate has not accepted this change"))?;
    let (Some(artifact_id), Some(version), Some(experiment_id)) = (
        decision["artifact_id"].as_str(),
        decision["candidate_sha256"].as_str(),
        decision["experiment_id"].as_str().map(str::to_owned),
    ) else {
        return Err(refused("the gate has not accepted this change"));
    };
    let staged = profiles::get(ledger, &ask.profile_id)?;
    let artifacts = &context.app.store.artifacts;
    let mut is_there = false;
    for file in &artifacts.get_manifest(artifact_id, version)?.files {
        let bytes = artifacts.read_file(artifact_id, version, &file.path.0)?;
        is_there |= serde_json::from_slice::<Value>(&bytes).is_ok_and(|found| {
            found["profile_id"] == staged.profile_id.as_str()
                && found["model_id"] == staged.model_id.as_str()
                && found["model_version"] == staged.model_version.as_str()
                && found["settings"] == staged.settings
        });
    }
    if !is_there {
        return Err(refused("the accepted change holds another profile"));
    }
    write(
        context,
        "profiles.verify",
        params,
        |ledger, tx, ask: VerifyRequest| {
            // Somebody can have staged other settings since they were read.
            if profiles::get_in(tx, &ask.profile_id)? != staged {
                return Err(LedgerError::StaleBase);
            }
            let verified = profiles::verify_in(ledger, tx, &ask.profile_id, &experiment_id)?;
            serde_json::to_value(verified)
                .map_err(|_| LedgerError::Internal("a profile does not serialize".into()))
        },
    )
}
