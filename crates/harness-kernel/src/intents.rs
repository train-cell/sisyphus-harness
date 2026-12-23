//! Start recovery of store intents (decision 0002, "Store intents and start recovery"). Before the socket opens, a
//! kernel finishes, reverts or reviews each intent that a crash left open. The decision that the act recorded says
//! what the store looks like after the act and before it. The store is read, and an intent is finished only when the
//! store is in the state after the act, reverted only when it is in the state before, and reviewed in every other
//! case. Nothing is guessed. A store that cannot be read stops the start, and the intents stay open for the next one.

use crate::home::Home;
use crate::logs;
use harness_ledger::Ledger;
use harness_ledger::commands::OpenIntent;
use harness_store::{OrganState, StagedState, Store, StoreError};
use serde_json::Value;
use std::io;

/// What the start did with the open intents.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Recovered {
    pub finished: usize,
    pub reverted: usize,
    pub reviewed: usize,
}

/// The verdict on one intent.
#[derive(Debug, PartialEq)]
enum Verdict {
    /// The store is in the state after the act: the answer recorded before the act is the answer.
    Finish(Value),
    /// The store is in the state before the act: the act did not run, so the intent is removed.
    Revert,
    /// No known state explains the store: a person decides, and the repeat answers that it needs a review.
    Review(&'static str),
}

/// Finishes, reverts or reviews every open intent of the ledger, against the state of the store.
pub fn recover(home: &Home, ledger: &Ledger, store: &Store) -> io::Result<Recovered> {
    let mut recovered = Recovered::default();
    let open = ledger
        .open_intents()
        .map_err(|error| io::Error::other(error.to_string()))?;
    for intent in &open {
        match judge(store, intent)? {
            Verdict::Finish(answer) => {
                ledger
                    .command_finish(&intent.key, &answer)
                    .map_err(|error| io::Error::other(error.to_string()))?;
                recovered.finished += 1;
            }
            Verdict::Revert => {
                ledger
                    .command_abort(&intent.key)
                    .map_err(|error| io::Error::other(error.to_string()))?;
                recovered.reverted += 1;
            }
            Verdict::Review(reason) => {
                ledger
                    .command_review(&intent.key)
                    .map_err(|error| io::Error::other(error.to_string()))?;
                logs::line(
                    home,
                    &format!("command needs review: {} ({reason})", intent.key.method),
                );
                recovered.reviewed += 1;
            }
        }
    }
    Ok(recovered)
}

fn store_error(error: StoreError) -> io::Error {
    io::Error::other(error.message().to_owned())
}

fn finish(answer: Option<Value>) -> Verdict {
    match answer {
        Some(answer) => Verdict::Finish(answer),
        None => Verdict::Review("the decision holds no answer"),
    }
}

/// The verdict for one intent. A decision that lacks a field the method needs is reviewed, not guessed at.
fn judge(store: &Store, intent: &OpenIntent) -> io::Result<Verdict> {
    let Some(decision) = &intent.decision else {
        return Ok(Verdict::Review("no decision was recorded"));
    };
    let field = |name: &str| decision.get(name).and_then(Value::as_str);
    let answer = decision
        .get("answer")
        .filter(|value| !value.is_null())
        .cloned();
    let Some(artifact) = field("artifact_id") else {
        return Ok(Verdict::Review("the decision names no artifact"));
    };
    match intent.key.method.as_str() {
        "store.stage_candidate" => {
            let Some(digest) = field("sha256") else {
                return Ok(Verdict::Review("the decision names no version"));
            };
            Ok(
                match store
                    .artifacts
                    .staged_state(artifact, digest)
                    .map_err(store_error)?
                {
                    StagedState::Complete => finish(answer),
                    StagedState::Absent => Verdict::Revert,
                    StagedState::Partial => {
                        Verdict::Review("the staged version is only partly stored")
                    }
                },
            )
        }
        "store.archive_organ" => {
            let Some(digest) = field("sha256") else {
                return Ok(Verdict::Review("the decision names no inventory"));
            };
            Ok(
                match store.artifacts.organ_state(artifact).map_err(store_error)? {
                    OrganState::Live => Verdict::Revert,
                    OrganState::Archived { inventory_sha256 } if inventory_sha256 == digest => {
                        finish(answer)
                    }
                    _ => Verdict::Review("the organ is in no state that its archive explains"),
                },
            )
        }
        "store.restore_organ" => Ok(
            match store.artifacts.organ_state(artifact).map_err(store_error)? {
                OrganState::Archived { .. } => Verdict::Revert,
                OrganState::Live => finish(answer),
                OrganState::Other => {
                    Verdict::Review("the organ is in no state that a restore explains")
                }
            },
        ),
        "store.rollback" => {
            let (Some(promoted), Some(target)) = (field("promoted_sha256"), field("target_sha256"))
            else {
                return Ok(Verdict::Review("the decision names no versions"));
            };
            let drift = store.artifacts.check_drift(artifact).map_err(store_error)?;
            let live_at = |digest: &str| {
                !drift.drifted
                    && drift.promoted.as_deref() == Some(digest)
                    && drift.live.as_deref() == Some(digest)
            };
            Ok(if live_at(target) {
                finish(answer)
            } else if live_at(promoted) {
                Verdict::Revert
            } else {
                Verdict::Review(
                    "the live version is neither the one before the rollback nor its target",
                )
            })
        }
        _ => Ok(Verdict::Review("no recovery is known for this method")),
    }
}
