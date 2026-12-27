//! What a proposed change is (plan §10.1 steps 3 and 4, H3, J3), as the kernel sees it in the files and in the manifests of both versions: its kind,
//! its ring, its size, what it asks for, and which level its authors need.

use crate::ability::{Policy, lowest_in};
use crate::app::App;
use crate::core_base;
use crate::errors::{KernelError, short};
use crate::methods::promotion::organ_kind;
use crate::rollout::needed_level;
use harness_guards::killswitch::Part;
use harness_ledger::evolution::candidates::{Mode, TrustRing};
use harness_ledger::evolution::proposals::Author;
use harness_ledger::{LedgerError, Transaction};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing as StoredRing,
};
use harness_store::{Change, ErrorCode, stricter};
use harness_trust::paths::Ring0List;
use serde::Deserialize;
use serde_json::{Value, json};

/// A person reads what a change asks for. Nobody reads more than this, and an answer has to hold it.
const MOST_ASKED: usize = 100;
const LARGEST_SUMMARY: usize = 32 * 1024;
/// The file in which a plugin says what it is.
const PLUGIN: &str = "organ.json";
/// The kinds of plugin that are code of the host (plan H3).
const HOST_KINDS: [&str; 3] = ["backend", "gateway", "surface"];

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
    says_what_it_is(app, &new)?;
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
    if !core_base::is_core(&new) {
        check_rights(wish.mode, &summary["asks_for"])?;
    }
    check_prune(wish.mode, &change)?;
    Ok(Proposed {
        kind: new.kind,
        ring,
        change,
        summary,
    })
}

#[derive(Deserialize)]
struct Said {
    kind: String,
    ring: StoredRing,
}

/// The owner sees the kind and the ring of the candidate, and whoever works with the plugin sees what its own file says. So both have to
/// say the same. What is wrong with a file that does not read is for the kit to say.
fn says_what_it_is(app: &App, new: &ArtifactManifest) -> Result<(), KernelError> {
    if !new.files.iter().any(|file| file.path.0 == PLUGIN) {
        return Ok(());
    }
    let text = app
        .store
        .artifacts
        .read_file(&new.artifact_id.0, &new.sha256.0, PLUGIN)?;
    let Ok(said) = serde_json::from_slice::<Said>(&text) else {
        return Ok(());
    };
    let is_host_code = new.kind == ArtifactKind::CoreCode && HOST_KINDS.contains(&&*said.kind);
    if (is_host_code || organ_kind(new.kind) == Some(&*said.kind)) && said.ring == new.ring {
        return Ok(());
    }
    Err(rule(
        "/sha256",
        "the plugin says in its organ.json that it is of another kind or of another ring",
    ))
}

/// The change starts from what is in use now (`core_base.rs`), and the owner has this kind of change switched on. It is asked before the comparison, and
/// again in the transaction that keeps the candidate.
pub fn starts_from_live(app: &App, wish: &Wish<'_>) -> Result<(), KernelError> {
    let is_new = wish.mode == Mode::OrganicGrowth;
    let part = if is_new {
        Part::Growth
    } else {
        Part::Evolution
    };
    app.guards.kill_switch.allows(part)?;
    let artifacts = &app.store.artifacts;
    let stale = || KernelError::from(LedgerError::StaleBase);
    if wish.baseline_sha256.is_none() != is_new {
        return Err(stale());
    }
    // The base first: of a part that was put away meanwhile neither version is there, and it is the ground that has gone.
    let old = wish
        .baseline_sha256
        .map(|digest| artifacts.get_manifest(wish.artifact_id, digest));
    let old = match old.transpose() {
        Err(error) if error.code() == ErrorCode::NotFound => return Err(stale()),
        found => found?,
    };
    let new = artifacts.get_manifest(wish.artifact_id, wish.sha256)?;
    // Whoever changes the judge hears that, and not that the judge has another text by now.
    let versions: Vec<&ArtifactManifest> = old.iter().chain([&new]).collect();
    if let Some(judge) = core_base::judge_in(&versions) {
        return Err(is_ring0(judge));
    }
    if !core_base::is_in_use(app, wish.baseline_sha256, old.as_ref(), &new)? {
        return Err(stale());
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
    if let Some(what) = ring0_of(old, new, change).first() {
        return Err(is_ring0(what));
    }
    match strictest(old, new) {
        StoredRing::Ring0 => Err(is_ring0(artifact_id)),
        StoredRing::Ring1 => Ok(TrustRing::Ring1),
        StoredRing::Ring2a => Ok(TrustRing::Ring2a),
        StoredRing::Ring2b => Ok(TrustRing::Ring2b),
    }
}

fn strictest(old: Option<&ArtifactManifest>, new: &ArtifactManifest) -> StoredRing {
    old.map_or(new.ring, |old| stricter(old.ring, new.ring))
}

/// What only a person changes, among the parts and the files of a change. The files of the core have the paths of the checkout. A skill may
/// have a folder `scripts` of its own. The gate asks the same once more, long after the proposal.
#[must_use]
pub fn ring0_of(
    old: Option<&ArtifactManifest>,
    new: &ArtifactManifest,
    change: &Change,
) -> Vec<String> {
    let ring = strictest(old, new);
    let is_of_the_owner = |one: &ArtifactManifest| one.kind == ArtifactKind::SoulModule;
    if ring == StoredRing::Ring0 || is_of_the_owner(new) || old.is_some_and(is_of_the_owner) {
        return vec![new.artifact_id.0.clone()];
    }
    if ring != StoredRing::Ring1 {
        return Vec::new();
    }
    let protected = Ring0List::built_in();
    let judge = change.files.iter().filter(|path| protected.contains(path));
    judge.cloned().collect()
}

fn is_ring0(what: &str) -> KernelError {
    let message = short(&format!(
        "{what} is a part of Ring 0, which only a person changes"
    ));
    KernelError::new(-32001, "ERR_RING0", message)
}

/// A repair stays inside the rights that the artifact has. What a new part asks for stands in its summary, for the person who decides.
///
/// The code of the core is not asked: all of it runs with the rights that the program has, and what limits those is Ring 0, which no change of it
/// touches. There a new file is only a new file. What it brings stands in the summary too, for the person who merges it.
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
    let change = &proposed.change;
    let lowest = lowest_in(tx, authors, needed_level(proposed.ring), now_ms)?;
    let Some(small) = Policy::built_in().map(|policy| &policy.small_size) else {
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
