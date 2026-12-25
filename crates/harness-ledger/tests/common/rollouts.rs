//! A real ledger with accepted changes, and real sessions whose tasks end well or badly.

use super::candidates::{proposal, trial};
use super::runs::{RUN, SESSION, event, key, submit_goal};
use super::{Home, contract, fresh_clocked, hash_of, receipt, seed_session_on};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::evolution::candidates::{self, CandidateRecord, CandidateStatus as Status};
use harness_ledger::evolution::look::Rules;
use harness_ledger::evolution::proposals::{self, Author, NewProposal};
use harness_ledger::evolution::rollout::{self, Served};
use harness_ledger::evolution::{brake, gate};
use harness_ledger::journal::{self, JournalState};
use harness_ledger::runs::{self, EventDraft, FinishRun, SubmitRun, TransitionRun};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::trials::{self, NewTrial};
use harness_ledger::used::{Used, UsedPart};
use harness_ledger::{FixedClock, Ledger, LedgerError, Result};
use harness_protocol::contracts_generated::run_generated::{
    RunEventType, RunMode, RunState, Surface,
};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use rusqlite::Transaction;
use serde_json::{Value, json};
use std::sync::Arc;

pub const PILOT: &str = "project-one";
pub const DAY: i64 = 24 * 60 * 60 * 1000;
/// Those of `policy/promotion.json`.
pub const RULES: Rules = Rules {
    share: 0.2,
    sessions: 20,
    looks: 20,
    days: 30,
    shadow_sessions: 5,
    shadow_days: 14,
    margin: 0.1,
    most_growth: 1.1,
    level: 0.05,
};

/// What happens in a session.
#[derive(Clone, Copy)]
pub struct Day {
    pub end: &'static str,
    pub tokens: i64,
    /// Steps that end with this code.
    pub code: &'static str,
    pub errors: i64,
}

pub const GOOD: Day = Day {
    end: "succeeded",
    tokens: 1_000,
    code: "ERR_EXIT_CODE",
    errors: 0,
};
pub const BAD: Day = Day {
    end: "failed",
    ..GOOD
};

/// What a run says that it used: these parts, with this model.
pub fn used(model: &str, parts: &[impl AsRef<str>]) -> Used {
    let parts = parts.iter().map(|id| UsedPart {
        part_id: id.as_ref().to_owned(),
        tokens: None,
    });
    Used {
        model_id: model.into(),
        flags: vec![],
        parts: parts.collect(),
        offered: vec![],
    }
}

pub struct World {
    pub home: Home,
    pub ledger: Ledger,
    pub clock: Arc<FixedClock>,
}

/// What the gate says about a candidate.
pub fn decision(candidate: &CandidateRecord, word: &str, decides: &str) -> Value {
    let state = if word == "accept" { "passed" } else { "failed" };
    let code = if word == "accept" {
        "PASS"
    } else {
        "REJECT_REGRESSION"
    };
    json!({
        "format": "gate_decision/1", "candidate_id": candidate.candidate_id, "artifact_id": candidate.artifact_id,
        "trust_ring": candidate.trust_ring, "candidate_sha256": candidate.candidate_sha256,
        "baseline_sha256": candidate.baseline_sha256, "experiment_id": "plan-one", "decision": word, "decides": decides,
        "checks": [{"check": "regression", "state": state, "code": code, "text": "για τη σύγκριση", "value": null, "needed": null}],
        "policy_sha256": hash_of("policy"), "evidence_sha256": hash_of("evidence"),
    })
}

impl World {
    pub fn new() -> Self {
        let (home, ledger, clock) = fresh_clocked();
        seed_session_on(&ledger, SESSION);
        submit_goal(&ledger, "cmd-1", "goal").unwrap();
        Self {
            home,
            ledger,
            clock,
        }
    }

    pub fn write<T>(&self, work: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T> {
        self.ledger.write(work)
    }

    /// The code of a refusal.
    pub fn refused<T>(&self, work: impl FnOnce(&Transaction<'_>) -> Result<T>) -> &'static str {
        self.write(work).err().expect("it is refused").code()
    }

    /// A change of `artifact` with this content, as the engine proposes it. A test changes what it wants to be different.
    pub fn propose(
        &self,
        id: &str,
        artifact: &str,
        content: &str,
        edit: impl FnOnce(&mut NewProposal),
    ) {
        self.clock.advance(1_000);
        let trial_id = trial(&self.ledger, artifact, "evolution");
        let mut new = proposal(id, &trial_id, content);
        new.candidate.artifact_id = artifact.into();
        edit(&mut new);
        self.write(|tx| proposals::propose_in(&self.ledger, tx, &new))
            .unwrap();
    }

    /// What a person has taught, as the engine writes it down for them.
    pub fn lesson(&self, id: &str, artifact: &str, case: &str) {
        self.propose_for(id, artifact, case, |_| {});
    }

    /// A change that repairs what has failed twice in real work, so it need not pay for itself.
    pub fn repair(&self, id: &str, artifact: &str, edit: impl FnOnce(&mut NewProposal)) {
        let case = super::cases::failed_twice(&self.ledger);
        self.propose_for(id, artifact, case, edit);
    }

    /// A change for this case.
    pub fn propose_for(
        &self,
        id: &str,
        artifact: &str,
        case: &str,
        edit: impl FnOnce(&mut NewProposal),
    ) {
        let wish = NewTrial {
            cluster_id: case.into(),
            artifact_id: artifact.into(),
            part: "evolution".into(),
            run_id: RUN.into(),
        };
        let begun = self.write(|tx| trials::begin_in(&self.ledger, tx, &wish, 0, |_| Ok(())));
        let mut new = proposal(id, &begun.unwrap().trial_id, id);
        new.candidate.artifact_id = artifact.into();
        new.candidate.cluster_id = case.into();
        edit(&mut new);
        self.write(|tx| proposals::propose_in(&self.ledger, tx, &new))
            .unwrap();
    }

    pub fn candidate(&self, id: &str) -> CandidateRecord {
        candidates::get(&self.ledger, id).unwrap()
    }

    pub fn status(&self, id: &str) -> Status {
        self.candidate(id).status
    }

    pub fn reason(&self, id: &str) -> Option<String> {
        proposals::get(&self.ledger, id).unwrap().reason
    }

    pub fn decide(&self, id: &str, word: &str, decides: &str) {
        let said = decision(&self.candidate(id), word, decides);
        self.write(|tx| gate::decide_in(&self.ledger, tx, &said, false))
            .unwrap();
    }

    pub fn accepted(&self, id: &str, artifact: &str, decides: &str) {
        self.propose(id, artifact, id, |_| {});
        self.decide(id, "accept", decides);
    }

    pub fn shadow(&self, id: &str) -> Result<()> {
        self.write(|tx| rollout::shadow_in(&self.ledger, tx, id, PILOT, 1))
    }

    pub fn canary(&self, id: &str) -> Result<()> {
        self.write(|tx| rollout::canary_in(&self.ledger, tx, id, &RULES))
    }

    /// A change about which nobody has to decide, up to the beginning of its canary.
    pub fn in_canary(&self, id: &str, artifact: &str) {
        self.accepted(id, artifact, "automatic");
        self.shadow(id).unwrap();
        self.canary(id).unwrap();
    }

    /// The same for a change that starts from this version, by these models.
    pub fn in_canary_by(&self, id: &str, artifact: &str, old: &str, models: &[(&str, &str)]) {
        self.propose(id, artifact, id, |new| {
            new.candidate.baseline_sha256 = Some(hash_of(old));
            new.authors = authors(models);
        });
        self.decide(id, "accept", "automatic");
        self.shadow(id).unwrap();
        self.canary(id).unwrap();
    }

    pub fn session_in(&self, session: &str, project: &str, surface: Surface) {
        let new = NewSession {
            session_id: Some(session.into()),
            surface,
            mode: RunMode::Ask,
            model_profile: "local/small".into(),
            project_id: Some(project.into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        };
        sessions::create(&self.ledger, &new).unwrap();
    }

    pub fn submit(
        &self,
        session: &str,
        project: &str,
        run: &str,
        parent: Option<&str>,
        origin: Option<OriginId>,
    ) {
        let mut contract = contract(run, session, "Διόρθωσε το test", &[("tests", true)]);
        contract.project.project_id.0 = project.into();
        // The helpers of these tests change nothing, so they can work beside each other.
        if parent.is_some() {
            contract.editable_scope.clear();
        }
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: parent.map(str::to_owned),
        };
        runs::submit_from(&self.ledger, request, origin).unwrap();
    }

    pub fn versions(&self, run: &str, may_serve: bool) -> Vec<Served> {
        self.write(|tx| {
            rollout::versions_in(&self.ledger, tx, run, &RULES, |_| may_serve, |_, _| true)
        })
        .unwrap()
    }

    pub fn starts(&self, run: &str) {
        for to in [RunState::Queued, RunState::Running] {
            self.step(run, to);
        }
    }

    /// A step of a running task that ends with this code.
    pub fn steps(&self, run: &str, code: &str, call: i64) {
        self.step_of(run, "bash", code, call);
    }

    pub fn step_of(&self, run: &str, tool: &str, code: &str, call: i64) {
        let mut wish = event(0, None, None, vec![]);
        wish.run_id = run.into();
        wish.draft = EventDraft {
            event_type: RunEventType::ToolResult,
            payload: json!({"tool": tool, "turn": 0, "call": call, "ok": false, "code": code, "failure_key": hash_of(code)}),
            handle: None,
            correlation_id: None,
        };
        runs::append_event(&self.ledger, &wish).unwrap();
    }

    /// A run that works and ends. Every part of the harness that was ever changed has a live version, and the run has worked with it.
    pub fn works(&self, run: &str, day: Day) {
        let sql = "SELECT DISTINCT artifact_id FROM evolution_candidates ORDER BY artifact_id";
        let parts: Vec<String> = self
            .ledger
            .read(|connection| {
                let mut statement = connection.prepare(sql)?;
                let rows = statement.query_map([], |row| row.get(0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .unwrap();
        self.works_with(run, day, Some(&used("small", &parts)));
    }

    /// The same for a run that says itself what it used, or says nothing.
    pub fn works_with(&self, run: &str, day: Day, used: Option<&Used>) {
        self.starts(run);
        for call in 0..day.errors {
            self.steps(run, day.code, call);
        }
        let wish = Reservation {
            run_id: run.into(),
            attempt: 1,
            provider_id: "local".into(),
            tokens_high: day.tokens,
            cost_usd_high: None,
            turn: None,
            model_id: None,
        };
        let entry = budget::reserve(&self.ledger, &wish).unwrap().entry_id;
        budget::settle(&self.ledger, &entry, 0, Some(day.tokens), None).unwrap();
        self.step(run, RunState::Verifying);
        let is_good = day.end == "succeeded";
        let outcome = if is_good { "passed" } else { "failed" };
        let told = receipt(
            run,
            day.end,
            (!is_good).then_some("checks_failed"),
            &[("tests", outcome)],
        );
        let finish = FinishRun {
            key: key(&format!("end-{run}")),
            lease_epoch: 0,
            receipt: serde_json::from_value(told).unwrap(),
        };
        runs::finish_with(&self.ledger, &finish, used).unwrap();
    }

    fn step(&self, run: &str, to: RunState) {
        let step = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to,
            reason: None,
        };
        runs::transition(&self.ledger, &step).unwrap();
    }

    /// One new session with one task. `day` says how it goes with the version that the session has. The answer is that version.
    pub fn session(&self, name: &str, id: &str, day: impl FnOnce(&str) -> Day) -> String {
        self.clock.advance(60_000);
        self.session_in(name, PILOT, Surface::Tui);
        let run = format!("run-{name}");
        self.submit(name, PILOT, &run, None, None);
        let served = self.versions(&run, true);
        let arm = served
            .into_iter()
            .find(|one| one.candidate_id == id)
            .unwrap()
            .arm;
        self.works(&run, day(&arm));
        arm
    }

    /// Keeps a look, as the kernel does before each step.
    pub fn look(&self, id: &str) -> rollout::Rollout {
        self.write(|tx| {
            let look = rollout::look_on(tx, id, &RULES)?;
            rollout::keep_look_in(tx, id, &look)
        })
        .unwrap();
        rollout::get(&self.ledger, id).unwrap().unwrap()
    }

    /// The store has put this version in the place of the other one.
    pub fn switch(
        &self,
        artifact: &str,
        candidate: Option<&str>,
        old: Option<&str>,
        new: &str,
    ) -> Result<()> {
        let row = journal::prepare(&self.ledger, artifact, candidate, old, new)?;
        journal::move_to(&self.ledger, &row.journal_id, JournalState::Switched)?;
        journal::move_to(&self.ledger, &row.journal_id, JournalState::Finalized).map(drop)
    }

    /// A change that is in use, after a canary that ended well.
    pub fn in_use(&self, id: &str, artifact: &str, old: &str) {
        self.in_use_by(id, artifact, old, &[]);
    }

    pub fn in_use_by(&self, id: &str, artifact: &str, old: &str, models: &[(&str, &str)]) {
        self.in_canary_by(id, artifact, old, models);
        self.well(id);
        self.switch(artifact, Some(id), Some(&hash_of(old)), &hash_of(id))
            .unwrap();
    }

    /// Sessions until the canary has ended well.
    pub fn well(&self, id: &str) {
        let mut new = 0;
        for number in 0.. {
            new += i32::from(self.session(&format!("{id}-{number}"), id, |_| GOOD) == "new");
            if new == 20 {
                break;
            }
        }
        self.look(id);
    }

    pub fn failed_in_a_row(&self, model: Option<(&str, &str)>) -> u32 {
        brake::failures(&self.ledger, model).unwrap().failed
    }

    /// Changes the file as another program could.
    pub fn raw(&self, sql: &str) {
        let connection = rusqlite::Connection::open(self.home.ledger_path()).unwrap();
        connection.execute(sql, []).unwrap();
    }
}

pub fn code<T>(result: Result<T>) -> &'static str {
    result.err().as_ref().map_or("fine", LedgerError::code)
}

/// The exact models that wrote a change.
pub fn authors(models: &[(&str, &str)]) -> Vec<Author> {
    let named = models.iter().map(|(provider, model)| Author {
        provider_id: (*provider).into(),
        model_id: (*model).into(),
        version: "rev-1".into(),
        quantization: None,
    });
    named.collect()
}
