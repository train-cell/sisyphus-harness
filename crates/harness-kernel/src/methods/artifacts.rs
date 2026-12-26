//! Handlers for the store methods that act on artifacts and organs (plan Appendix B, M1.1c). The store keeps
//! the files, the versions and the live pointer; these handlers check each call, then call the store. The
//! blob methods are in `store.rs`.

use super::records::Listing;
use super::store::sha256_param;
use super::{Context, act, decode};
use crate::errors::KernelError;
use crate::session::Principal;
use harness_guards::killswitch::Part;
use harness_ledger::evolution::{organs, proposals};
use harness_ledger::{Space, journal};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, OriginKind, TrustRing,
};
use harness_protocol::validate;
use harness_store::names::{is_id, safe_relative_path};
use harness_store::{ArtifactStore, ErrorCode, OrganState, StoreError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;

/// The largest page of artifact or organ ids.
const MAX_PAGE: u32 = 200;

/// One page of sorted keys after `after`, and the cursor of the next page.
fn page(
    keys: Vec<String>,
    listing: &Listing,
) -> Result<(Vec<String>, Option<String>), KernelError> {
    if listing.limit == 0 || listing.limit > MAX_PAGE {
        return Err(KernelError::contract_rule(
            "/limit",
            "a page holds one to 200 records",
        ));
    }
    let after = listing.cursor.as_deref();
    let rest: Vec<String> = keys
        .into_iter()
        .filter(|key| after.is_none_or(|cursor| key.as_str() > cursor))
        .collect();
    let limit = listing.limit as usize;
    if rest.len() > limit {
        let items: Vec<String> = rest[..limit].to_vec();
        let next = items.last().cloned();
        Ok((items, next))
    } else {
        Ok((rest, None))
    }
}

/// `store.list_artifacts`: the artifacts, with the digest of each one that is live.
pub fn list_artifacts(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: Listing = decode(params)?;
    let (ids, next) = page(context.app.store.artifacts.list()?, &request)?;
    let mut items = Vec::with_capacity(ids.len());
    for id in ids {
        let current = context.app.store.artifacts.current(&id)?;
        items.push(json!({"artifact_id": id, "current_sha256": current}));
    }
    Ok(json!({"items": items, "next_cursor": next}))
}

/// `store.list_organs`: the archived organs, a page at a time, and which of them the owner turned off.
pub fn list_organs(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: Listing = decode(params)?;
    let artifacts = &context.app.store.artifacts;
    let (ids, next) = page(artifacts.archived()?, &request)?;
    let mut off = Vec::new();
    for id in &ids {
        if artifacts.is_off(id)? {
            off.push(id);
        }
    }
    Ok(json!({"items": ids, "disabled": off, "next_cursor": next}))
}

#[derive(Serialize, Deserialize)]
struct ArtifactRef {
    artifact_id: String,
    sha256: String,
}

pub(super) fn artifact_id_of(text: &str) -> Result<&str, KernelError> {
    if is_id(text) {
        Ok(text)
    } else {
        Err(KernelError::params(
            &harness_protocol::error::ContractError::new(
                harness_protocol::error::Code::SchemaPattern,
                "/artifact_id",
                "an artifact id is a plain identifier",
            ),
        ))
    }
}

/// `store.get_manifest`: one version of an artifact, checked against its digest.
pub fn get_manifest(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ArtifactRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let digest = sha256_param(&json!({"sha256": request.sha256}))?;
    let manifest = context.app.store.artifacts.get_manifest(id, &digest)?;
    serde_json::to_value(&manifest).map_err(|_| KernelError::internal())
}

#[derive(Serialize, Deserialize)]
struct StageRequest {
    candidate: String,
    manifest: Value,
}

/// The candidate is a folder below `candidates/`, and no part of its path is a link.
fn check_candidate(context: &Context<'_>, name: &str) -> Result<(), KernelError> {
    let mut folder = context.app.home.root().join("candidates");
    for segment in name.split('/') {
        folder.push(segment);
        if !fs::symlink_metadata(&folder).is_ok_and(|meta| meta.is_dir()) {
            return Err(
                StoreError::new(ErrorCode::NotFound, "no candidate folder has that name").into(),
            );
        }
    }
    Ok(())
}

/// What the harness wrote by itself is stored only while the owner allows it: a new part needs the switch for growth, and a change of
/// one that is live needs the one for evolution. So a trial that still runs when the owner turns a switch off leaves nothing.
/// What a person, an import or an upstream project wrote does not ask.
fn check_switch(context: &Context<'_>, manifest: &ArtifactManifest) -> Result<(), KernelError> {
    if manifest.origin.kind != OriginKind::Harness {
        return Ok(());
    }
    let live = context
        .app
        .store
        .artifacts
        .current(&manifest.artifact_id.0)?;
    let part = if live.is_some() {
        Part::Evolution
    } else {
        Part::Growth
    };
    Ok(context.app.guards.kill_switch.allows(part)?)
}

/// `store.stage_candidate`: a candidate folder under `candidates/` becomes a stored version (system only). The
/// manifest is checked against its schema first, then the store checks the files against it.
pub fn stage_candidate(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: StageRequest = decode(params)?;
    let name = safe_relative_path(&request.candidate)?;
    validate("ArtifactManifest", &request.manifest).map_err(|error| KernelError::params(&error))?;
    let manifest: ArtifactManifest =
        serde_json::from_value(request.manifest).map_err(|_| KernelError::internal())?;
    let folder = context.app.home.root().join("candidates").join(&name);
    // The decision: the stage gives the version digest that the manifest states, and the store checks that it is so.
    // A repeat never comes here, so it answers also when the worker has removed its folder.
    let plan = || -> Result<Value, KernelError> {
        check_switch(context, &manifest)?;
        check_candidate(context, &name)?;
        Ok(json!({
            "kind": "stage",
            "artifact_id": manifest.artifact_id.0,
            "sha256": manifest.sha256.0,
            "answer": {"artifact_id": manifest.artifact_id.0, "sha256": manifest.sha256.0},
        }))
    };
    act(
        Space::Normal,
        context,
        "store.stage_candidate",
        params,
        plan,
        || {
            check_switch(context, &manifest)?;
            check_candidate(context, &name)?;
            let digest = context.app.store.artifacts.stage(&folder, &manifest)?;
            Ok(json!({"artifact_id": manifest.artifact_id.0, "sha256": digest}))
        },
    )
}

/// `store.rollback`: moves the live pointer back to an earlier version. The store reads no policy flag for it.
pub fn rollback(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ArtifactRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let digest = sha256_param(&json!({"sha256": request.sha256}))?;
    // The receipt IDs and the time are chosen before the act, so that a start which finds the switch done gives
    // the receipt that the act gives. The decision names the version before the act and the one it moves to.
    let planned = context.app.store.artifacts.plan_rollback();
    let plan = || -> Result<Value, KernelError> {
        // A rollback that the store would refuse is refused here, before an intent is written: the refusal is the
        // store's own, and an intent exists only for a rollback that may run. A repeat finds the stored answer first.
        let promoted = context.app.store.artifacts.check_rollback(id, &digest)?;
        check_goes_back(context, id, &digest)?;
        // The receipt reports the live version as it was before the switch, which is the promoted one: the switch
        // refuses a live folder that differs from it (`harness-store/tests/switch.rs` pins this receipt).
        let receipt = ArtifactStore::rollback_receipt(id, &planned, &promoted, &promoted);
        Ok(json!({
            "kind": "rollback",
            "artifact_id": id,
            "promoted_sha256": promoted,
            "target_sha256": digest,
            "answer": serde_json::to_value(&receipt).map_err(|_| KernelError::internal())?,
        }))
    };
    act(
        Space::Reserve,
        context,
        "store.rollback",
        params,
        plan,
        || {
            // A call without a command has no plan.
            check_goes_back(context, id, &digest)?;
            let receipt = context
                .app
                .store
                .artifacts
                .rollback_planned(id, &digest, &planned)?;
            serde_json::to_value(&receipt).map_err(|_| KernelError::internal())
        },
    )
}

/// Going back needs no gate, so it leads only to a version that came before the live one.
fn check_goes_back(context: &Context<'_>, id: &str, digest: &str) -> Result<(), KernelError> {
    let line = journal::line(&context.app.ledger, id)?;
    if line.iter().any(|one| one.sha256 == digest) {
        return Ok(());
    }
    Err(KernelError::new(
        -32005,
        "ERR_APPROVAL_REQUIRED",
        "this version does not come before the live one, so only the gate brings it into use",
    ))
}

#[derive(Serialize, Deserialize)]
struct IdRef {
    artifact_id: String,
}

/// `store.check_drift`: whether the live folder differs from the promoted version.
pub fn check_drift(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: IdRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let report = context.app.store.artifacts.check_drift(id)?;
    Ok(json!({
        "artifact_id": report.artifact_id,
        "promoted": report.promoted,
        "live": report.live,
        "drifted": report.drifted,
        "detail": report.detail,
    }))
}

/// The harness puts away by itself only a text that is in use, only while the owner lets such changes go through, and nothing that somebody
/// has edited (plan H3, the gate of Ring 2A). `SOUL.md` is the owner's (see `proposed.rs`). While a change of the part is open, the part stays:
/// without its live version the change could not end as its trial says. The owner may always.
fn may_put_away(context: &Context<'_>, id: &str) -> Result<(), KernelError> {
    if *context.principal == Principal::Owner {
        return Ok(());
    }
    let needs_the_owner =
        |why: &'static str| Err(KernelError::new(-32005, "ERR_APPROVAL_REQUIRED", why));
    let (guards, artifacts) = (&context.app.guards, &context.app.store.artifacts);
    guards.kill_switch.allows(Part::Evolution)?;
    let Some(live) = artifacts.current(id)? else {
        return match artifacts.organ_state(id)? {
            // It waits for its owner, or a person has laid it there. The gate has seen nothing of it.
            OrganState::Live => {
                needs_the_owner("no version of this part is in use, so only the owner puts it away")
            }
            // Nothing is here or it is away already, and the store has its own words for that.
            _ => Ok(()),
        };
    };
    let manifest = artifacts.get_manifest(id, &live)?;
    if manifest.kind == ArtifactKind::SoulModule {
        return needs_the_owner("only the owner decides about SOUL.md");
    }
    if manifest.ring != TrustRing::Ring2a {
        return needs_the_owner("this part runs, so only the owner puts it away");
    }
    guards.auto_promote.allows()?;
    if let Some((change, status)) = proposals::open_change(&context.app.ledger, id)? {
        let why = format!(
            "the change {change} of this part is open ({status}), so the part stays. Wait until the change has ended, or reject the \
             change, or put the part away as the owner"
        );
        return Err(KernelError::new(-32002, "ERR_CANDIDATE_OPEN", why));
    }
    if artifacts.check_drift(id)?.drifted {
        return Err(StoreError::new(
            ErrorCode::HumanDriftDetected,
            "somebody has edited this part, so only the owner puts it away",
        )
        .into());
    }
    Ok(())
}

/// `store.archive_organ`: puts an organ away with every byte it has. What the owner pinned stays.
pub fn archive_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: IdRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    // The archive gives the digest of the live folder's inventory, which is known before the act.
    let plan = || -> Result<Value, KernelError> {
        organs::check_free(&context.app.ledger, id)?;
        may_put_away(context, id)?;
        crate::left::give_up(context.app, id)?;
        let digest = context.app.store.artifacts.planned_archive_digest(id)?;
        Ok(json!({
            "kind": "archive",
            "artifact_id": id,
            "sha256": digest,
            "answer": {"artifact_id": id, "archived_sha256": digest},
        }))
    };
    act(
        Space::Normal,
        context,
        "store.archive_organ",
        params,
        plan,
        || {
            organs::check_free(&context.app.ledger, id)?;
            // A call without a command has no plan.
            may_put_away(context, id)?;
            crate::fault::point("kernel.put_away.after_question");
            crate::left::give_up(context.app, id)?;
            let digest = context.app.store.artifacts.archive(id)?;
            Ok(json!({"artifact_id": id, "archived_sha256": digest}))
        },
    )
}

/// `store.restore_organ`: restores an archived organ to its live folder. What the owner has turned off only the owner brings back.
pub fn restore_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: IdRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let plan = || -> Result<Value, KernelError> {
        // A restore of an organ that is not archived is refused here, before an intent is written (see `rollback`).
        context.app.store.artifacts.check_restore(id)?;
        Ok(json!({
            "kind": "restore",
            "artifact_id": id,
            "answer": {"artifact_id": id, "restored": true},
        }))
    };
    act(
        Space::Normal,
        context,
        "store.restore_organ",
        params,
        plan,
        || {
            context.app.store.artifacts.restore(id)?;
            Ok(json!({"artifact_id": id, "restored": true}))
        },
    )
}

/// `store.disable_organ`: the owner turns a part off. It goes to the archive, and only the owner brings it back.
pub fn disable_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: IdRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let artifacts = &context.app.store.artifacts;
    let plan = || -> Result<Value, KernelError> {
        organs::check_free(&context.app.ledger, id)?;
        let digest = match artifacts.organ_state(id)? {
            OrganState::Archived { inventory_sha256 } => inventory_sha256,
            _ => artifacts.planned_archive_digest(id)?,
        };
        Ok(json!({
            "kind": "disable",
            "artifact_id": id,
            "sha256": digest,
            "answer": {"artifact_id": id, "archived_sha256": digest},
        }))
    };
    act(
        Space::Normal,
        context,
        "store.disable_organ",
        params,
        plan,
        || {
            organs::check_free(&context.app.ledger, id)?;
            let digest = artifacts.disable(id)?;
            Ok(json!({"artifact_id": id, "archived_sha256": digest}))
        },
    )
}

/// `store.enable_organ`: the owner turns a part on again, with the same bytes.
pub fn enable_organ(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: IdRef = decode(params)?;
    let id = artifact_id_of(&request.artifact_id)?;
    let plan = || -> Result<Value, KernelError> {
        // A refusal comes before an intent is written (see `rollback`).
        context.app.store.artifacts.check_enable(id)?;
        Ok(json!({
            "kind": "enable",
            "artifact_id": id,
            "answer": {"artifact_id": id, "restored": true},
        }))
    };
    act(
        Space::Normal,
        context,
        "store.enable_organ",
        params,
        plan,
        || {
            context.app.store.artifacts.enable(id)?;
            Ok(json!({"artifact_id": id, "restored": true}))
        },
    )
}
