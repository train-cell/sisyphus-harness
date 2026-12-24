//! What a proposed change is (plan §10.1 steps 3 and 4, H3, J3), as the kernel sees it in the files and in the manifests of both versions: its kind,
//! its ring, its size, what it asks for, and which level its authors need.

use crate::ability::{Judged, Policy, Reason, judge};
use crate::app::App;
use crate::errors::{KernelError, short};
use harness_guards::killswitch::Part;
use harness_ledger::ability::{self, ModelRef};
use harness_ledger::evolution::candidates::{Mode, TrustRing};
use harness_ledger::evolution::proposals::Author;
use harness_ledger::{LedgerError, Transaction};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing as StoredRing,
};
use harness_store::{Change, stricter};
use harness_trust::paths::Ring0List;
use serde_json::{Value, json};

/// A person reads what a change asks for. Nobody reads more than this, and an answer has to hold it.
const MOST_ASKED: usize = 100;
const LARGEST_SUMMARY: usize = 32 * 1024;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Which version somebody wants to put in the place of which one.
#[derive(Debug, Clone, Copy)]
pub struct Wish<'a> {
    pub artifact_id: &'a str,
    pub sha256: &'a str,
    /// Nothing for a new part.
    pub baseline_sha256: Option<&'a str>,
    pub mode: Mode,
}

/// The change between the two versions.
#[derive(Debug, Clone)]
pub struct Proposed {
    pub kind: ArtifactKind,
    pub ring: TrustRing,
    pub change: Change,
    /// What the candidate keeps of it, for a person.
    pub summary: Value,
}

/// Compares the two versions as the store has them. For large ones that takes seconds, so nobody may hold the ledger meanwhile.
pub fn compare(app: &App, wish: &Wish<'_>) -> Result<Proposed, KernelError> {
    starts_from_live(app, wish)?;
    let artifacts = &app.store.artifacts;
    let new = artifacts.get_manifest(wish.artifact_id, wish.sha256)?;
    let old = match wish.baseline_sha256 {
        Some(digest) => Some(artifacts.get_manifest(wish.artifact_id, digest)?),
        None => None,
    };
    let change = artifacts.change(wish.artifact_id, wish.baseline_sha256, wish.sha256)?;
    if change.files.is_empty() {
        return Err(rule(
            "/sha256",
            "this version is the live one, so nothing changes",
        ));
    }
    let ring = ring_of(wish.artifact_id, old.as_ref(), &new, &change)?;
    if old.is_some_and(|old| old.kind != new.kind) {
        return Err(rule("/sha256", "a change keeps the kind of its artifact"));
    }
    let summary =
        json!({"files": change.files, "lines": change.lines, "asks_for": change.asks_for});
    // What somebody has stored as a secret is not shown, wherever it stands.
    let summary = app.trust.redactor()?.value(&summary);
    if change.asks_for.len() > MOST_ASKED || summary.to_string().len() > LARGEST_SUMMARY {
        let message = format!(
            "{} files change and {} things are asked for, which nobody can look through",
            change.files.len(),
            change.asks_for.len()
        );
        return Err(KernelError::new(-32004, "ERR_CHANGE_TOO_LARGE", message));
    }
    check_rights(wish.mode, &summary["asks_for"])?;
    check_prune(wish.mode, &change)?;
    Ok(Proposed {
        kind: new.kind,
        ring,
        change,
        summary,
    })
}

/// The change starts from what is live now, and the owner has this kind of change switched on. It is asked before the comparison, and
/// again in the transaction that keeps the candidate.
pub fn starts_from_live(app: &App, wish: &Wish<'_>) -> Result<(), KernelError> {
    let is_new = wish.mode == Mode::OrganicGrowth;
    let part = if is_new {
        Part::Growth
    } else {
        Part::Evolution
    };
    app.guards.kill_switch.allows(part)?;
    let live = app.store.artifacts.current(wish.artifact_id)?;
    if live.as_deref() != wish.baseline_sha256 || live.is_none() != is_new {
        return Err(KernelError::from(LedgerError::StaleBase));
    }
    Ok(())
}

/// The stricter ring of the two versions: a part does not become less strict by a change of itself. Nobody proposes a change of Ring 0, which
/// judges the change, or of the owner's `SOUL.md`.
fn ring_of(
    artifact_id: &str,
    old: Option<&ArtifactManifest>,
    new: &ArtifactManifest,
    change: &Change,
) -> Result<TrustRing, KernelError> {
    let both = || old.into_iter().chain([new]);
    if both().any(|one| one.kind == ArtifactKind::SoulModule) {
        return Err(KernelError::new(
            -32001,
            "ERR_DENIED",
            "only the owner changes SOUL.md",
        ));
    }
    let ring = both().fold(StoredRing::Ring2a, |ring, one| stricter(ring, one.ring));
    let ring = match ring {
        StoredRing::Ring0 => return Err(is_ring0(artifact_id)),
        StoredRing::Ring1 => TrustRing::Ring1,
        StoredRing::Ring2a => TrustRing::Ring2a,
        StoredRing::Ring2b => TrustRing::Ring2b,
    };
    // The files of the core have the paths of the checkout. A skill may have a folder `scripts` of its own.
    let protected = Ring0List::built_in();
    let judge = change.files.iter().find(|path| protected.contains(path));
    match judge.filter(|_| ring == TrustRing::Ring1) {
        Some(path) => Err(is_ring0(path)),
        None => Ok(ring),
    }
}

fn is_ring0(what: &str) -> KernelError {
    let message = short(&format!(
        "{what} is a part of Ring 0, which only a person changes"
    ));
    KernelError::new(-32001, "ERR_RING0", message)
}

/// A repair stays inside the rights that the artifact has. What a new part asks for stands in its summary, for the person who decides.
fn check_rights(mode: Mode, asks_for: &Value) -> Result<(), KernelError> {
    let asked: Vec<&str> = asks_for
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if mode == Mode::OrganicGrowth || asked.is_empty() {
        return Ok(());
    }
    Err(KernelError::new(
        -32001,
        "ERR_MORE_RIGHTS",
        short(&format!(
            "a repair asks for nothing new: {}",
            asked.join(", ")
        )),
    ))
}

/// Nobody has tried what a prune adds, because nobody looks for that in one.
fn check_prune(mode: Mode, change: &Change) -> Result<(), KernelError> {
    if mode != Mode::HomeostasisPrune || (change.came == 0 && change.new_files.is_empty()) {
        return Ok(());
    }
    Err(rule(
        "/contract/mode",
        "a prune only takes something away, and this version has something new",
    ))
}

fn rule(path: &str, message: &str) -> KernelError {
    KernelError::from(LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    })
}

/// A change has the lowest level of all models that wrote a part of it, and with level 1 it has to be small (J3).
pub fn check_level(
    tx: &Transaction<'_>,
    authors: &[Author],
    proposed: &Proposed,
    now_ms: i64,
) -> harness_ledger::Result<()> {
    let policy = Policy::built_in();
    let change = &proposed.change;
    let needed = if proposed.ring == TrustRing::Ring1 {
        2
    } else {
        1
    };
    let mut lowest = 2;
    for author in authors {
        let (level, why) = level_of(tx, policy, author, now_ms)?;
        if level < needed {
            return Err(LedgerError::Refused {
                code: "ERR_ABILITY_LEVEL",
                rpc: -32001,
                message: format!(
                    "{} has level {level} and this change needs level {needed}: {why}",
                    author.model_id
                ),
            });
        }
        lowest = lowest.min(level);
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

/// Nothing records which version of a model has answered, so the version that somebody names here can only lower the level: it has to be
/// measured itself, and every other version of the model that was measured in the last weeks counts too. The lowest one decides.
fn level_of(
    tx: &Transaction<'_>,
    policy: Option<&Policy>,
    author: &Author,
    now_ms: i64,
) -> harness_ledger::Result<(u8, String)> {
    let named = judged(tx, policy, author, now_ms)?;
    let mut lowest = (named.level, named.reason.text().to_owned());
    let days = policy.map_or(0, |policy| policy.counted_days);
    let since_ms = now_ms.saturating_sub(days.saturating_mul(DAY_MS));
    let found = ability::versions_since(tx, &author.provider_id, &author.model_id, since_ms);
    let versions = match found {
        Ok(versions) => versions,
        Err(LedgerError::Corrupt(_)) => return Ok((0, Reason::Damaged.text().to_owned())),
        Err(error) => return Err(error),
    };
    for (version, quantization) in versions {
        let other = Author {
            version,
            quantization,
            ..author.clone()
        };
        let found = judged(tx, policy, &other, now_ms)?;
        // What was measured with another ruler says nothing here.
        if found.reason != Reason::OtherExercises && found.level < lowest.0 {
            let why = format!(
                "its version {} has this level, and nobody can prove which one was asked",
                other.version
            );
            lowest = (found.level, why);
        }
    }
    Ok(lowest)
}

fn judged(
    tx: &Transaction<'_>,
    policy: Option<&Policy>,
    author: &Author,
    now_ms: i64,
) -> harness_ledger::Result<Judged> {
    let model = ModelRef {
        provider_id: &author.provider_id,
        model_id: &author.model_id,
        version: &author.version,
        quantization: author.quantization.as_deref(),
    };
    match ability::standing_in(tx, &model) {
        Ok(standing) => Ok(judge(policy, &standing, now_ms)),
        Err(LedgerError::Corrupt(_)) => Ok(Judged::nothing(Reason::Damaged)),
        Err(error) => Err(error),
    }
}
