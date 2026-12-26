//! `promotion.approve`, `promotion.start_shadow`, `promotion.start_canary`, `promotion.promote`, `promotion.roll_back`,
//! `store.approve_and_promote`, `promotion.rollout`, `promotion.versions` and `promotion.note_shadow`: the way of an accepted change into
//! use and back (plan §10.1, §10.4). Each step names a change and answers with where it stands then. A step that is done already changes
//! nothing, so a call that was cut off can be sent again.

use super::artifacts::artifact_id_of;
use super::guarded::once;
use super::store::sha256_param;
use super::trust_approvals::{check_speaks_for_owner, question, speaks_for_owner_now};
use super::{Context, command_key, decode, given, only_keys, write, write_with};
use crate::change_answers;
use crate::errors::KernelError;
use crate::gate;
use crate::left;
use crate::rollout::{self as steps, Way};
use crate::session::Principal;
use crate::troubles::Trouble;
use crate::trust::call;
use harness_ledger::Space;
use harness_ledger::evolution::candidates::CandidateStatus as Status;
use harness_ledger::evolution::pages::{self, Filter};
use harness_ledger::evolution::proposals::Proposal;
use harness_ledger::evolution::rollout::{self, Choice, Served, Story};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// One step of one change at a time, and none while the store acts for somebody else. The first answer to a command is its only one.
fn step<T: DeserializeOwned + Serialize>(
    context: &Context<'_>,
    name: &str,
    params: &Value,
    act: impl FnOnce(&T) -> Result<String, KernelError>,
) -> Result<Value, KernelError> {
    let ask: T = decode(params)?;
    let app = context.app;
    let _one_at_a_time = app.hold_store();
    if let Some(command_id) = context.command_id.as_deref()
        && let Some(answer) = app
            .ledger
            .command_replay(&command_key(context, name, params, command_id), params)?
    {
        return Ok(answer);
    }
    let candidate_id = act(&ask)?;
    let story = rollout::story(&context.app.ledger, &candidate_id)?;
    // The end of a change is written down on a full disk too, and a step forward is not taken then.
    let space = match story.status {
        Status::Rejected | Status::RolledBack | Status::Undecided => {
            left::tidy_held(app);
            Space::Reserve
        }
        _ => Space::Normal,
    };
    let answer = told(story)?;
    write_with(space, context, name, params, |_, _, _: Value| Ok(answer))
}

/// Where a change stands.
fn told(story: Story) -> Result<Value, KernelError> {
    let waits_for = steps::waits_for(&story, gate::rules()?);
    let mut told = serde_json::to_value(story).map_err(|_| KernelError::internal())?;
    told["waits_for"] = json!(waits_for);
    Ok(told)
}

#[derive(Deserialize, Serialize)]
struct CandidateRef {
    candidate_id: String,
}

/// `promotion.rollout`: where a change stands, what its sessions have shown, and what goes with it when it is taken back.
pub fn rollout_of(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: CandidateRef = decode(params)?;
    told(rollout::story(&context.app.ledger, &ask.candidate_id)?)
}

/// `promotion.ask_owner`: the question to the owner about a change that waits for them, for the list of questions and for their devices (D67).
/// The answer comes to `trust.approval_resolve`.
pub fn ask_owner(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: CandidateRef = decode(params)?;
    let app = context.app;
    let _store_waits = app.hold_store();
    let act = || {
        let asked = change_answers::ask(app, &ask.candidate_id)?;
        let approvals = app.trust.approvals()?;
        question(&asked, &call(|| approvals.owner_devices())?)
    };
    once(
        context,
        "promotion.ask_owner",
        params,
        || Ok(json!({})),
        act,
    )
}

#[derive(Deserialize, Serialize)]
struct ApproveRequest {
    candidate_id: String,
    /// The version that the owner has read.
    candidate_sha256: String,
}

/// `promotion.approve`: the yes of the owner, to this version and to what the gate has said about it.
pub fn approve(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    step(
        context,
        "promotion.approve",
        params,
        |ask: &ApproveRequest| {
            Way::of(context.app, &ask.candidate_id)?.approve(&ask.candidate_sha256)?;
            Ok(ask.candidate_id.clone())
        },
    )
}

#[derive(Deserialize, Serialize)]
struct ShadowRequest {
    candidate_id: String,
    /// The one project in which the new version is watched and tried.
    pilot_project_id: String,
}

/// `promotion.start_shadow`: the new version shows what it would choose. A change that the owner decides waits for the owner first.
pub fn start_shadow(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    step(
        context,
        "promotion.start_shadow",
        params,
        |ask: &ShadowRequest| {
            Way::of(context.app, &ask.candidate_id)?.shadow(&ask.pilot_project_id)?;
            Ok(ask.candidate_id.clone())
        },
    )
}

/// `promotion.start_canary`: a share of the new sessions of the project gets the new version, when the shadow has shown enough.
pub fn start_canary(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    step(
        context,
        "promotion.start_canary",
        params,
        |ask: &CandidateRef| {
            Way::of(context.app, &ask.candidate_id)?.canary()?;
            Ok(ask.candidate_id.clone())
        },
    )
}

/// `promotion.promote`: the new version becomes the live one when its canary has ended well. It is taken back when it was worse.
pub fn promote(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    step(
        context,
        "promotion.promote",
        params,
        |ask: &CandidateRef| {
            Way::of(context.app, &ask.candidate_id)?.promote()?;
            Ok(ask.candidate_id.clone())
        },
    )
}

#[derive(Deserialize, Serialize)]
struct UndoRequest {
    candidate_id: String,
    reason: String,
    /// The later changes of the same part go too.
    #[serde(default)]
    with_later: bool,
    /// The `live` of `store.check_drift`: the edited files that the owner has seen and lets go. A copy of them stays in the store.
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    edited_sha256: Option<Option<String>>,
}

/// `promotion.roll_back`: takes a change back, in whatever state it is. It works with every switch off. Files that a person has edited are
/// overwritten only when the owner names them. A device that acts for the owner takes back what was let in or waits for the owner, but nothing of
/// the core.
pub fn roll_back(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    check_speaks_for_owner(context)?;
    step(
        context,
        "promotion.roll_back",
        params,
        |ask: &UndoRequest| {
            if ask.edited_sha256.is_some() && *context.principal != Principal::Owner {
                return Err(KernelError::new(
                    -32001,
                    "ERR_DENIED",
                    "only the owner lets files go that somebody has edited",
                ));
            }
            let _mark_stays = speaks_for_owner_now(context)?;
            if matches!(context.principal, Principal::Device(_)) {
                steps::check_device_undoes(context.app, &ask.candidate_id)?;
            }
            let undo = steps::Undo {
                reason: &ask.reason,
                with_later: ask.with_later,
                edited: ask.edited_sha256.as_ref().map(Option::as_deref),
            };
            steps::roll_back(context.app, &ask.candidate_id, undo)?;
            Ok(ask.candidate_id.clone())
        },
    )
}

#[derive(Deserialize, Serialize)]
struct VersionRef {
    artifact_id: String,
    sha256: String,
}

/// `store.approve_and_promote`: the same steps, for whoever knows the part and its version. The owner says yes with it. A lesson is in use
/// then, and every other change goes on with its shadow and its canary.
pub fn approve_and_promote(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    step(
        context,
        "store.approve_and_promote",
        params,
        |ask: &VersionRef| {
            let app = context.app;
            artifact_id_of(&ask.artifact_id)?;
            sha256_param(&json!({"sha256": ask.sha256}))?;
            let id = open_change(context, ask)?;
            let is_the_owner = *context.principal == Principal::Owner;
            if is_the_owner {
                Way::of(app, &id)?.approve(&ask.sha256)?;
            }
            let way = Way::of(app, &id)?;
            let is_only_approved = way.status() != Status::Canary && !way.is_lesson();
            if !(is_the_owner && is_only_approved) {
                way.promote()?;
            }
            Ok(id)
        },
    )
}

/// The change that has brought this version, the newest one.
fn open_change(context: &Context<'_>, ask: &VersionRef) -> Result<String, KernelError> {
    let filter = Filter {
        artifact_id: Some(ask.artifact_id.clone()),
        ..Filter::default()
    };
    let mut after: Option<String> = None;
    loop {
        let page = pages::page(&context.app.ledger, &filter, 100, after.as_deref())?;
        let brought = page
            .items
            .into_iter()
            .map(|one| one.candidate)
            .find(|one| one.candidate_sha256 == ask.sha256);
        if let Some(found) = brought {
            return Ok(found.candidate_id);
        }
        after = page.next_cursor;
        if after.is_none() {
            break;
        }
    }
    Err(KernelError::new(
        -32005,
        "ERR_APPROVAL_REQUIRED",
        "no change has brought this version, so nobody has judged it",
    ))
}

#[derive(Deserialize, Serialize)]
struct RunRef {
    run_id: String,
}

/// `promotion.versions`: which versions a run uses that are not the live ones. A canary whose sessions speak against it ends here, before
/// anybody gets its version once more, and it ends on a full disk too.
pub fn versions(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let ask: RunRef = decode(params)?;
    Ok(json!({"versions": served(context, &ask.run_id)?}))
}

/// The versions that a run uses in the place of the live ones.
pub(super) fn served(context: &Context<'_>, run_id: &str) -> Result<Vec<Served>, KernelError> {
    let app = context.app;
    if !rollout::is_any_served(&app.ledger)? {
        return Ok(Vec::new());
    }
    let rules = gate::rules()?;
    let unreadable = app.ledger.write_with(Space::Reserve, |tx| {
        let open = rollout::open_for_in(&app.ledger, tx, run_id, &rules.watch)?;
        rollout::look_at_in(&app.ledger, tx, open.in_canary(), &rules.watch)?;
        Ok(open.unreadable)
    })?;
    for candidate_id in unreadable {
        app.troubles.tell(Trouble {
            code: "ERR_LEDGER_CORRUPT",
            artifact_id: None,
            candidate_id: Some(candidate_id),
            detail: "a part of its record does not read, so its trial has ended",
        });
    }
    left::tidy(app);
    // A version that cannot be read is not whole.
    let is_whole = |part: &str, sha256: &str| {
        let artifacts = &app.store.artifacts;
        artifacts.is_whole(part, sha256).unwrap_or(false)
    };
    Ok(app.ledger.write(|tx| {
        let may_serve = |proposal: &Proposal| steps::may_serve(app, tx, proposal);
        rollout::versions_in(&app.ledger, tx, run_id, &rules.watch, may_serve, is_whole)
    })?)
}

#[derive(Deserialize, Serialize)]
struct ShadowNote {
    candidate_id: String,
    run_id: String,
    choices: Vec<Choice>,
}

/// `promotion.note_shadow`: what the new version would have chosen in a run, beside what the live one chose.
pub fn note_shadow(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "promotion.note_shadow",
        params,
        |ledger, tx, ask: ShadowNote| {
            rollout::note_in(ledger, tx, &ask.candidate_id, &ask.run_id, &ask.choices)?;
            serde_json::to_value(rollout::watched_on(tx, &ask.candidate_id)?)
                .map_err(|error| harness_ledger::LedgerError::Internal(error.to_string()))
        },
    )
}
