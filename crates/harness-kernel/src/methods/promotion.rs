//! `promotion.propose`, `promotion.candidates` and `promotion.reject`: what the self-upgrade engine wants to change (plan §10.1 steps 3, 4 and
//! 11, §10.6, H3, J3). The files of the two versions decide what a change is and what it asks for. What the engine or a model says about it
//! is kept for a person to read and decides nothing.

use super::trust_approvals::speaks_for_owner_now;
use super::{Context, decode, write, write_with};
use crate::change_answers;
use crate::errors::KernelError;
use crate::proposed::{self, Wish};
use crate::rollout::{check_brake, check_circle, keys_before};
use crate::session::Principal;
use harness_ledger::evolution::brake::is_lesson;
use harness_ledger::evolution::candidates::{CandidateStatus, NewCandidate};
use harness_ledger::evolution::contracts::ChangeContract;
use harness_ledger::evolution::economics::Economics;
use harness_ledger::evolution::pages::{self, Filter};
use harness_ledger::evolution::proposals::{self, Author, NewProposal, Proposal};
use harness_ledger::{LedgerError, Space};
use harness_protocol::contracts_generated::artifact_generated::ArtifactKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::PoisonError;

#[derive(Deserialize, Serialize)]
struct ProposeRequest {
    trial_id: String,
    cluster_id: String,
    artifact_id: String,
    /// The version that the change makes, already staged.
    sha256: String,
    /// The live version that it starts from. Null for a new part.
    baseline_sha256: Option<String>,
    /// The exact models that wrote a part of it.
    authors: Vec<Author>,
    contract: ChangeContract,
    economics: Economics,
}

/// What `promotion.propose` answers when a change has to pay for itself after all.
const UNKNOWN_CASE: &str = "the ledger has stored no task that went wrong and no lesson of a person for this case, so the change has to pay for itself";

#[derive(Serialize)]
struct Proposed {
    #[serde(flatten)]
    proposal: Proposal,
    no_exemption: Option<&'static str>,
}

impl ProposeRequest {
    fn wish(&self) -> Wish<'_> {
        Wish {
            artifact_id: &self.artifact_id,
            sha256: &self.sha256,
            baseline_sha256: self.baseline_sha256.as_deref(),
            mode: self.contract.mode,
        }
    }
}

/// `promotion.propose`: one change of one artifact, with everything that it needs, or nothing.
pub fn propose(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let app = context.app;
    // The ledger has one writer, and to compare two large versions takes long. What comes of it counts only when this call is no repeat.
    let asked = decode::<ProposeRequest>(params)?;
    let compared = proposed::compare(app, &asked.wish());
    let before = keys_before(app, &asked.artifact_id);
    // No part goes away or comes back between the look at its live version and the word in the ledger that a change of it is open.
    let _one_at_a_time = app
        .store_acts
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    write(
        context,
        "promotion.propose",
        params,
        |ledger, tx, ask: ProposeRequest| {
            let proposed = compared.map_err(as_ledger)?;
            // Another version can have gone live since. The files of a version never change.
            proposed::starts_from_live(app, &ask.wish()).map_err(as_ledger)?;
            // A person who teaches something is no loop, and may want again what was there before.
            if !is_lesson(
                &ask.cluster_id,
                &text_of(proposed.kind)?,
                Some(proposed.ring),
            ) {
                check_brake(tx)?;
                check_circle(&before.map_err(as_ledger)?, &proposed.change.key)?;
            }
            proposed::check_level(tx, &ask.authors, &proposed, ledger.now_ms())?;
            let new = NewProposal {
                trial_id: ask.trial_id,
                change_key: proposed.change.key,
                candidate: NewCandidate {
                    candidate_id: Some(ask.contract.candidate_id.clone()),
                    mode: ask.contract.mode,
                    cluster_id: ask.cluster_id,
                    artifact_id: ask.artifact_id,
                    organ_kind: organ_kind(proposed.kind).map(str::to_owned),
                    artifact_type: text_of(proposed.kind)?,
                    trust_ring: proposed.ring,
                    baseline_sha256: ask.baseline_sha256,
                    candidate_sha256: ask.sha256,
                    summary: proposed.summary,
                },
                authors: ask.authors,
                contract: ask.contract,
                economics: ask.economics,
            };
            let proposal = proposals::propose_in(ledger, tx, &new)?;
            // The engine hears it when the ledger does not know the case for which the change should not have to pay.
            let is_refused =
                new.economics.exempt_reason.is_some() && proposal.economics.exempt_reason.is_none();
            to_value(&Proposed {
                proposal,
                no_exemption: is_refused.then_some(UNKNOWN_CASE),
            })
        },
    )
}

/// The kind of organ that an artifact is, when it is one (plan H3).
pub const fn organ_kind(kind: ArtifactKind) -> Option<&'static str> {
    match kind {
        ArtifactKind::Skill | ArtifactKind::Hook => Some("skill_hook"),
        ArtifactKind::TokenizerProfile | ArtifactKind::TokenizerCodec => Some("tokenizer"),
        ArtifactKind::VerifierScript | ArtifactKind::McpPolicy => Some("toolpack"),
        ArtifactKind::CronBlueprint => Some("automation"),
        ArtifactKind::GatewayFilter => Some("gateway"),
        ArtifactKind::ContextPolicy | ArtifactKind::CompactionTemplate => Some("memory_context"),
        ArtifactKind::PromptModule
        | ArtifactKind::SoulModule
        | ArtifactKind::RoutingPolicy
        | ArtifactKind::CoreCode => None,
    }
}

#[derive(Deserialize, Serialize)]
struct CandidatesRequest {
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    artifact_id: Option<String>,
    #[serde(default)]
    cluster_id: Option<String>,
    #[serde(default)]
    status: Option<CandidateStatus>,
}

/// `promotion.candidates`: what was proposed, the newest first, with the reason of each rejection.
pub fn candidates(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: CandidatesRequest = decode(params)?;
    let filter = Filter {
        artifact_id: ask.artifact_id,
        cluster_id: ask.cluster_id,
        status: ask.status,
    };
    let page = pages::page(
        &context.app.ledger,
        &filter,
        ask.limit,
        ask.cursor.as_deref(),
    )?;
    Ok(to_value(&page)?)
}

#[derive(Deserialize, Serialize)]
struct RejectRequest {
    candidate_id: String,
    reason: String,
    #[serde(default)]
    is_untried: bool,
}

/// `promotion.reject`: ends a candidate for good. Its reason stays, so the same change is not tried again. With `is_untried` it only
/// makes room, and the same change may come again. It works on a full disk too: a no must not wait for room. A device that acts for the owner
/// says no only to a change that waits for the owner, and its no is the one of the owner.
pub fn reject(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let mark_stays = speaks_for_owner_now(context)?;
    let is_a_device = matches!(context.principal, Principal::Device(_));
    let is_the_owner = *context.principal == Principal::Owner;
    let ended = write_with(
        Space::Reserve,
        context,
        "promotion.reject",
        params,
        |ledger, tx, ask: RejectRequest| {
            let (id, why) = (&ask.candidate_id, &ask.reason);
            if is_a_device {
                if ask.is_untried {
                    return Err(as_ledger(KernelError::denied()));
                }
                return to_value(&change_answers::reject_waiting_in(ledger, tx, id, why)?);
            }
            to_value(&if ask.is_untried {
                proposals::lapse_in(ledger, tx, id, why)?
            } else {
                proposals::reject_in(ledger, tx, id, why, is_the_owner)?
            })
        },
    )?;
    drop(mark_stays);
    crate::left::tidy(context.app);
    Ok(ended)
}

fn to_value(value: &impl Serialize) -> harness_ledger::Result<Value> {
    serde_json::to_value(value).map_err(|error| LedgerError::Internal(error.to_string()))
}

fn text_of(kind: ArtifactKind) -> harness_ledger::Result<String> {
    let text = to_value(&kind)?;
    Ok(text.as_str().unwrap_or_default().to_owned())
}

/// A refusal inside the transaction of a command.
fn as_ledger(error: KernelError) -> LedgerError {
    LedgerError::Refused {
        code: error.code,
        rpc: error.rpc,
        message: error.message,
    }
}
