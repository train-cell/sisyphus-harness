//! A desk for changes of the harness: the real app with one run, on which a test makes versions live, takes trials and proposes.

use super::candidates::{File, wish, written};
use super::in_process::{RUN, World, call, code};
use harness_kernel::session::Session;
use harness_ledger::trials::{self, NewTrial};
use serde_json::{Value, json};

/// The kind, the ring and the files of a version.
pub type Version<'a> = (&'a str, &'a str, &'a [File<'a>]);

pub struct Desk {
    pub world: World,
    pub system: Session,
}

impl Desk {
    pub fn new() -> Self {
        let world = World::new();
        world.home.switches(true, true);
        let system = world.session("system.token");
        Self { world, system }
    }

    /// Stores a version that the harness has written, and gives its digest.
    pub fn stage(&mut self, id: &str, kind: &str, ring: &str, files: &[File<'_>]) -> String {
        let manifest = written(&self.world.home, id, kind, ring, files);
        let digest = manifest["sha256"].as_str().unwrap().to_owned();
        let ask = json!({"candidate": id, "manifest": manifest});
        call(&mut self.system, "store.stage_candidate", ask);
        digest
    }

    pub fn live(&mut self, id: &str, kind: &str, ring: &str, files: &[File<'_>]) -> String {
        let digest = self.stage(id, kind, ring, files);
        let artifacts = &self.world.app.store.artifacts;
        artifacts.promote(id, &digest).unwrap();
        digest
    }

    pub fn trial(&self, artifact: &str, part: &str) -> String {
        self.trial_for("case-1", artifact, part)
    }

    pub fn trial_for(&self, case: &str, artifact: &str, part: &str) -> String {
        let new = NewTrial {
            cluster_id: case.into(),
            artifact_id: artifact.into(),
            part: part.into(),
            run_id: RUN.into(),
        };
        let ledger = &self.world.app.ledger;
        let begun = ledger.write(|tx| trials::begin_in(ledger, tx, &new, 0, |_| Ok(())));
        begun.unwrap().trial_id
    }

    /// The call for a change of a live artifact.
    pub fn wish(&self, id: &str, artifact: &str, old: &str, new: &str) -> Value {
        let trial = self.trial(artifact, "evolution");
        wish(id, artifact, Some(old), new, &trial)
    }

    /// The call for a new part.
    pub fn grown(&mut self, id: &str, artifact: &str, version: Version<'_>) -> Value {
        let new = self.stage(artifact, version.0, version.1, version.2);
        let trial = self.trial(artifact, "growth");
        wish(id, artifact, None, &new, &trial)
    }

    /// The call for a repair of an artifact that is live as `old`.
    pub fn repair(&mut self, artifact: &str, old: Version<'_>, new: Version<'_>) -> Value {
        let old = self.live(artifact, old.0, old.1, old.2);
        let new = self.stage(artifact, new.0, new.1, new.2);
        self.wish("cand-1", artifact, &old, &new)
    }

    pub fn refusal(&mut self, wish: Value) -> String {
        let refused = code(&mut self.system, "promotion.propose", wish);
        let all = json!({"limit": 10});
        let page = call(&mut self.system, "promotion.candidates", all);
        assert_eq!(
            page["items"],
            json!([]),
            "a refused proposal leaves nothing"
        );
        refused
    }

    /// The refusal with its words.
    pub fn refused(&mut self, wish: &Value) -> Value {
        let error = answer(&mut self.system, "promotion.propose", wish)["error"].take();
        assert!(error.is_object(), "it was accepted: {wish}");
        error
    }
}

/// A call that may be refused.
pub fn answer(session: &mut Session, method: &str, params: &Value) -> Value {
    let request = json!({"jsonrpc": "2.0", "id": "req-1", "method": method, "params": params});
    session.handle(request.to_string().as_bytes()).message
}
