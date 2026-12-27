//! Start recovery of store intents (decision 0002, "Store intents and start recovery"). Before the socket opens, a
//! kernel finishes, reverts or reviews each intent that a crash left open. The decision that the act recorded says
//! what the store looks like after the act and before it. The store is read, and an intent is finished only when the
//! store is in the state after the act, reverted only when it is in the state before, and reviewed in every other
//! case. Nothing is guessed. A store that cannot be read stops the start, and the intents stay open for the next one.

use crate::home::Home;
use crate::logs;
use harness_ledger::commands::OpenIntent;
use harness_ledger::{Ledger, effects, sealed_approvals};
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

impl Recovered {
    pub const fn add(&mut self, other: Self) {
        self.finished += other.finished;
        self.reverted += other.reverted;
        self.reviewed += other.reviewed;
    }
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

/// Finishes, reverts or reviews every open intent of a store command, against the state of the store.
pub fn recover(home: &Home, ledger: &Ledger, store: &Store) -> io::Result<Recovered> {
    let is_ours = |method: &str| method.starts_with("store.");
    decide(home, ledger, is_ours, |intent| judge(store, intent))
}

/// The methods whose act takes long. While the kernel runs their open intent belongs to a command that runs.
const LONG: [&str; 4] = [
    "trust.run_sandboxed",
    "trust.run_place",
    "jobs.start",
    "trace.export_run",
];

/// The same for the acts of `methods::guarded::once`, while none of them runs.
pub fn recover_guarded(home: &Home, ledger: &Ledger) -> io::Result<Recovered> {
    let is_ours = |method: &str| !method.starts_with("store.") && !LONG.contains(&method);
    decide(home, ledger, is_ours, |intent| {
        judge_guarded(ledger, intent)
    })
}

/// The same for every method but those of the store, before the kernel serves.
pub fn recover_at_start(home: &Home, ledger: &Ledger) -> io::Result<Recovered> {
    let is_ours = |method: &str| !method.starts_with("store.");
    decide(home, ledger, is_ours, |intent| {
        judge_guarded(ledger, intent)
    })
}

/// The verdict on an act on a switch, a secret, an approval or a device. All but two can simply be done again: the second time finds
/// what the first one left.
fn judge_guarded(ledger: &Ledger, intent: &OpenIntent) -> io::Result<Verdict> {
    let decision = intent.decision.as_ref();
    let member = |name: &str| decision.and_then(|decision| decision.get(name));
    match intent.key.method.as_str() {
        // What has gone to the collector cannot be asked back, and nobody can ask it what it has.
        "trace.export_run" => Ok(Verdict::Review("the spans may have gone")),
        method if LONG.contains(&method) => {
            let run_id = member("run_id").and_then(Value::as_str);
            let (Some(run_id), Some(before)) = (run_id, member("effects").and_then(Value::as_u64))
            else {
                return Ok(Verdict::Review("the decision names no run"));
            };
            if member("changes") == Some(&Value::Bool(false)) {
                return Ok(Verdict::Revert);
            }
            // The effect is written down before the command starts, together with the use of its approval. The ledger has marked it as
            // unknown when it was opened, so its run waits until somebody has looked at the project.
            let effects = effects::list_for_run(ledger, run_id)
                .map_err(|error| io::Error::other(error.to_string()))?;
            let has_begun = effects.len() as u64 > before;
            Ok(if has_begun {
                Verdict::Review("the command may have run")
            } else {
                Verdict::Revert
            })
        }
        "trust.approval_resolve" => {
            let (Some(approval_id), Some(answer)) = (
                member("approval_id").and_then(Value::as_str),
                member("answer"),
            ) else {
                return Ok(Verdict::Review("the decision names no approval"));
            };
            let stored = sealed_approvals::load(ledger, approval_id)
                .map_err(|error| io::Error::other(error.to_string()))?;
            // An answer is given once, and nothing else was answered since this intent. It may have been used already.
            let is_given = stored.is_some_and(|stored| {
                let revision = answer.get("decision_revision").and_then(Value::as_i64);
                let record = &stored.row.record;
                let status = serde_json::to_value(record.status).ok();
                status.as_ref() == answer.get("status")
                    && revision.is_some_and(|given| record.decision_revision >= given)
            });
            Ok(if is_given {
                Verdict::Finish(answer.clone())
            } else {
                Verdict::Revert
            })
        }
        _ => Ok(Verdict::Revert),
    }
}

fn decide(
    home: &Home,
    ledger: &Ledger,
    is_ours: impl Fn(&str) -> bool,
    judge: impl Fn(&OpenIntent) -> io::Result<Verdict>,
) -> io::Result<Recovered> {
    let mut recovered = Recovered::default();
    let open = ledger
        .open_intents()
        .map_err(|error| io::Error::other(error.to_string()))?;
    for intent in open.iter().filter(|intent| is_ours(&intent.key.method)) {
        match judge(intent)? {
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

/// Every decision of this build carries its answer, so a decision without one is reviewed: it was written by another
/// build or edited by hand, and its answer is not known.
fn finish(answer: Option<Value>) -> Verdict {
    match answer {
        Some(answer) => Verdict::Finish(answer),
        None => Verdict::Review("the decision holds no answer"),
    }
}

/// The verdict for one intent. A decision that lacks a field the method needs is reviewed, not guessed at.
fn judge(store: &Store, intent: &OpenIntent) -> io::Result<Verdict> {
    // `command_begin` takes a decision for every intent, so a row without one exists only if it was edited by hand.
    let Some(decision) = &intent.decision else {
        return Ok(Verdict::Review("no decision was recorded"));
    };
    let field = |name: &str| decision.get(name).and_then(Value::as_str);
    let answer = decision
        .get("answer")
        .filter(|value| !value.is_null())
        .cloned();
    // A decision names its artifact and, per method, the digests below. This build always writes them, so a
    // decision that lacks one was written by another build or edited by hand, and is reviewed rather than completed.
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
                    // A stage changes nothing that is live and never writes over a version, so a stage that stopped
                    // halfway is run again: it completes the version, or it refuses one that a person changed.
                    StagedState::Absent | StagedState::Partial => Verdict::Revert,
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
        // An organ that is put away and not marked, or live and not yet put away, is one that the same call goes on with.
        "store.disable_organ" => {
            let Some(digest) = field("sha256") else {
                return Ok(Verdict::Review("the decision names no inventory"));
            };
            let state = store.artifacts.organ_state(artifact).map_err(store_error)?;
            let is_off = store.artifacts.is_off(artifact).map_err(store_error)?;
            Ok(match state {
                OrganState::Archived { inventory_sha256 } if inventory_sha256 == digest => {
                    if is_off {
                        finish(answer)
                    } else {
                        Verdict::Revert
                    }
                }
                OrganState::Live => Verdict::Revert,
                _ => Verdict::Review("the organ is in no state that turning it off explains"),
            })
        }
        // The plan refuses a restore of an organ that is not archived, so an intent exists only for a restore that
        // may run: a live organ means the restore ran, and an archived one means it did not.
        "store.restore_organ" | "store.enable_organ" => Ok(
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
        // These acts are the only methods of the store that write an intent in this build. Another method's intent can only come
        // from a build that knows more (an older kernel started on the same ledger), and nothing is known about its act.
        _ => Ok(Verdict::Review("no recovery is known for this method")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_ledger::commands::CommandKey;
    use harness_store::{Deps, MemoryBlobIndex, MemoryJournal, RandomIds, SystemClock};
    use serde_json::json;
    use std::path::Path;
    use std::sync::Arc;

    fn store(root: &Path) -> Store {
        Store::open(
            root,
            Deps {
                clock: Arc::new(SystemClock),
                ids: Arc::new(RandomIds),
                journal: Arc::new(MemoryJournal::default()),
                blob_index: Arc::new(MemoryBlobIndex::default()),
            },
        )
        .expect("the store opens in an empty directory")
    }

    fn intent(method: &str, decision: Option<Value>) -> OpenIntent {
        OpenIntent {
            key: CommandKey {
                principal: "system".into(),
                project_id: String::new(),
                command_id: "cmd".into(),
                method: method.into(),
            },
            decision,
        }
    }

    /// The verdict must be a review: a finish or a revert would let the start act on a decision that lacks what the
    /// act needs.
    fn reviewed(store: &Store, intent: &OpenIntent) {
        let verdict = judge(store, intent).expect("the intent is judged");
        assert!(
            matches!(verdict, Verdict::Review(_)),
            "{}: {verdict:?}",
            intent.key.method
        );
    }

    #[test]
    fn an_intent_without_a_decision_is_reviewed_and_not_completed() {
        let dir = tempfile::tempdir().expect("a directory");
        reviewed(&store(dir.path()), &intent("store.rollback", None));
    }

    #[test]
    fn a_decision_that_is_null_or_names_no_artifact_is_reviewed() {
        let dir = tempfile::tempdir().expect("a directory");
        let store = store(dir.path());
        for decision in [json!(null), json!({"kind": "stage", "sha256": "ab"})] {
            reviewed(&store, &intent("store.stage_candidate", Some(decision)));
        }
    }

    #[test]
    fn a_decision_that_lacks_its_version_inventory_or_target_is_reviewed() {
        let dir = tempfile::tempdir().expect("a directory");
        let store = store(dir.path());
        reviewed(
            &store,
            &intent(
                "store.stage_candidate",
                Some(json!({"artifact_id": "tool-a"})),
            ),
        );
        reviewed(
            &store,
            &intent(
                "store.archive_organ",
                Some(json!({"artifact_id": "tool-a"})),
            ),
        );
        reviewed(
            &store,
            &intent(
                "store.rollback",
                Some(json!({"artifact_id": "tool-a", "promoted_sha256": "ab"})),
            ),
        );
    }

    #[test]
    fn a_restore_whose_decision_holds_no_answer_is_reviewed_even_when_the_organ_is_live() {
        let dir = tempfile::tempdir().expect("a directory");
        std::fs::create_dir_all(dir.path().join("artifacts").join("tool-a"))
            .expect("the live folder");
        reviewed(
            &store(dir.path()),
            &intent(
                "store.restore_organ",
                Some(json!({"artifact_id": "tool-a"})),
            ),
        );
    }

    #[test]
    fn an_intent_of_a_method_this_build_does_not_recover_is_reviewed() {
        let dir = tempfile::tempdir().expect("a directory");
        reviewed(
            &store(dir.path()),
            &intent(
                "store.put_blob",
                Some(json!({"artifact_id": "tool-a", "answer": {}})),
            ),
        );
    }
}
