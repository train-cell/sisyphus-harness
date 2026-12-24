//! `promotion.propose`, `promotion.candidates` and `promotion.reject`: what the self-upgrade engine wants to change (plan §10.1 steps 3, 4 and
//! 11, §10.6, H3, J3). The files of the two versions decide what a change is and what it asks for. What the engine or a model says about it
//! is kept for a person to read and decides nothing.

use super::{Context, decode, write};
use crate::ability::{Judged, Policy, Reason, judge};
use crate::errors::{KernelError, short};
use crate::gate::ring0_of;
use harness_guards::killswitch::Part;
use harness_ledger::ability::{self, ModelRef};
use harness_ledger::evolution::candidates::{CandidateStatus, Mode, NewCandidate, TrustRing};
use harness_ledger::evolution::contracts::ChangeContract;
use harness_ledger::evolution::economics::Economics;
use harness_ledger::evolution::proposals::{self, Author, Filter, NewProposal};
use harness_ledger::{LedgerError, Transaction};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing as StoredRing,
};
use harness_store::Change;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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

/// `promotion.propose`: one change of one artifact, with everything that it needs, or nothing.
pub fn propose(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    write(
        context,
        "promotion.propose",
        params,
        |ledger, tx, ask: ProposeRequest| {
            let (manifest, change) = compared(context, &ask).map_err(as_ledger)?;
            let ring = check_rights(&ask, &manifest, &change).map_err(as_ledger)?;
            check_level(tx, &ask.authors, ring, &change, ledger.now_ms())?;
            let new = NewProposal {
                trial_id: ask.trial_id,
                change_key: change.key,
                candidate: NewCandidate {
                    candidate_id: Some(ask.contract.candidate_id.clone()),
                    mode: ask.contract.mode,
                    cluster_id: ask.cluster_id,
                    artifact_id: ask.artifact_id,
                    organ_kind: organ_kind(manifest.kind).map(str::to_owned),
                    artifact_type: text_of(manifest.kind)?,
                    trust_ring: ring,
                    baseline_sha256: ask.baseline_sha256,
                    candidate_sha256: ask.sha256,
                    summary: json!({"files": change.files, "lines": change.lines, "asks_for": change.asks_for}),
                },
                authors: ask.authors,
                contract: ask.contract,
                economics: ask.economics,
            };
            to_value(&proposals::propose_in(ledger, tx, &new)?)
        },
    )
}

/// The two versions as the store has them. The change starts from what is live now.
fn compared(
    context: &Context<'_>,
    ask: &ProposeRequest,
) -> Result<(ArtifactManifest, Change), KernelError> {
    let is_new = ask.contract.mode == Mode::OrganicGrowth;
    let part = if is_new {
        Part::Growth
    } else {
        Part::Evolution
    };
    context.app.guards.kill_switch.allows(part)?;
    let artifacts = &context.app.store.artifacts;
    let live = artifacts.current(&ask.artifact_id)?;
    if live != ask.baseline_sha256 || live.is_none() != is_new {
        return Err(KernelError::from(LedgerError::StaleBase));
    }
    let manifest = artifacts.get_manifest(&ask.artifact_id, &ask.sha256)?;
    let change = artifacts.change(&ask.artifact_id, live.as_deref(), &ask.sha256)?;
    if change.files.is_empty() {
        return Err(KernelError::contract_rule(
            "/sha256",
            "this version is the live one, so nothing changes",
        ));
    }
    Ok((manifest, change))
}

/// A repair stays inside the rights that the artifact has. What a new part asks for stands in its summary, for the person who decides.
/// Nobody proposes a change of Ring 0, which judges the change, or of the owner's `SOUL.md`.
fn check_rights(
    ask: &ProposeRequest,
    manifest: &ArtifactManifest,
    change: &Change,
) -> Result<TrustRing, KernelError> {
    if manifest.kind == ArtifactKind::SoulModule {
        return Err(KernelError::new(
            -32001,
            "ERR_DENIED",
            "only the owner changes SOUL.md",
        ));
    }
    let ring = match manifest.ring {
        StoredRing::Ring0 => return Err(is_ring0(&ask.artifact_id)),
        StoredRing::Ring1 => TrustRing::Ring1,
        StoredRing::Ring2a => TrustRing::Ring2a,
        StoredRing::Ring2b => TrustRing::Ring2b,
    };
    if let Some(path) = ring0_of(manifest, change).first() {
        return Err(is_ring0(path));
    }
    if ask.contract.mode != Mode::OrganicGrowth && !change.asks_for.is_empty() {
        let wanted = change.asks_for.join(", ");
        return Err(KernelError::new(
            -32001,
            "ERR_MORE_RIGHTS",
            short(&format!("a repair asks for nothing new: {wanted}")),
        ));
    }
    Ok(ring)
}

fn is_ring0(what: &str) -> KernelError {
    let message = short(&format!(
        "{what} is a part of Ring 0, which only a person changes"
    ));
    KernelError::new(-32001, "ERR_RING0", message)
}

/// A change has the lowest level of all models that wrote a part of it, and with level 1 it has to be small (J3).
fn check_level(
    tx: &Transaction<'_>,
    authors: &[Author],
    ring: TrustRing,
    change: &Change,
    now_ms: i64,
) -> harness_ledger::Result<()> {
    let policy = Policy::built_in();
    let needed = if ring == TrustRing::Ring1 { 2 } else { 1 };
    let mut lowest = 2;
    for author in authors {
        let model = ModelRef {
            provider_id: &author.provider_id,
            model_id: &author.model_id,
            version: &author.version,
            quantization: author.quantization.as_deref(),
        };
        let judged = match ability::standing_in(tx, &model) {
            Ok(standing) => judge(policy, &standing, now_ms),
            Err(LedgerError::Corrupt(_)) => Judged::nothing(Reason::Damaged),
            Err(error) => return Err(error),
        };
        if judged.level < needed {
            return Err(LedgerError::Refused {
                code: "ERR_ABILITY_LEVEL",
                rpc: -32001,
                message: format!(
                    "{} has level {} and this change needs level {needed}: {}",
                    author.model_id,
                    judged.level,
                    judged.reason.text()
                ),
            });
        }
        lowest = lowest.min(judged.level);
    }
    let Some(small) = policy.map(|policy| &policy.small_size) else {
        return Ok(());
    };
    let is_small = change.files.len() <= small.files && change.lines <= small.lines;
    if lowest >= 2 || is_small {
        return Ok(());
    }
    Err(LedgerError::Refused {
        code: "ERR_CHANGE_TOO_LARGE",
        rpc: -32004,
        message: format!(
            "{} files and {} lines change, and a model of level 1 may change {} and {}",
            change.files.len(),
            change.lines,
            small.files,
            small.lines
        ),
    })
}

/// The kind of organ that an artifact is, when it is one (plan H3).
const fn organ_kind(kind: ArtifactKind) -> Option<&'static str> {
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
    let page = proposals::page(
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
/// makes room, and the same change may come again.
pub fn reject(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let is_the_owner = *context.principal == Principal::Owner;
    write(
        context,
        "promotion.reject",
        params,
        |ledger, tx, ask: RejectRequest| {
            let (id, why) = (&ask.candidate_id, &ask.reason);
            to_value(&if ask.is_untried {
                proposals::lapse_in(ledger, tx, id, why)?
            } else {
                proposals::reject_in(ledger, tx, id, why, is_the_owner)?
            })
        },
    )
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
