//! Runs of a person and of trials as the runtime writes them, for the tests of what the observer sees.

use super::{contract, hash_of, receipt, routes::World, runs::key};
use harness_ledger::budget::{self, Reservation};
use harness_ledger::observe::{self, Findings, ObservedRun, Unread};
use harness_ledger::runs::{
    self, EventDraft, FinishRun, RunEventRequest, SubmitRun, TransitionRun,
};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::telemetry::NewTelemetry;
use harness_ledger::{FixedClock, Ledger, routes};
use harness_protocol::contracts_generated::run_generated::{
    CheckKind, RunEventType, RunMode, RunState, Surface, TaskContract, ToolClass,
};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use serde_json::{Value, json};

pub const TALK: &str = "talk-one";

pub struct Desk(World);

impl Desk {
    pub fn new() -> Self {
        let desk = Self(World::new());
        desk.session(TALK, Surface::Tui);
        desk
    }

    pub fn ledger(&self) -> &Ledger {
        &self.0.ledger
    }

    pub fn clock(&self) -> &FixedClock {
        &self.0.clock
    }

    /// The file of the ledger, for a test that damages it.
    pub fn file(&self) -> std::path::PathBuf {
        self.0.file()
    }

    /// The router has chosen a model for the run, and it was paid for.
    pub fn decide(&self, run: &str) {
        let decision = json!({
            "run_id": run, "step": 0, "task_class": "bug_fix", "language": "mixed", "project_type": "python",
            "policy": "3b".repeat(32), "preference": "balanced",
            "eligible": [{"route_id": "small", "provider_id": "local", "model_id": "small", "model_revision": "1", "local": true}],
            "refused": [], "selected": "small", "reason": "το φθηνότερο που αρκεί"
        });
        routes::record(self.ledger(), &decision).unwrap();
        let wish = Reservation {
            run_id: run.into(),
            attempt: 1,
            provider_id: "local".into(),
            tokens_high: 2_000,
            cost_usd_high: Some(0.05),
            turn: Some(1),
            model_id: Some("small".into()),
        };
        let entry = budget::reserve(self.ledger(), &wish).unwrap().entry_id;
        budget::settle(self.ledger(), &entry, 0, Some(1_050), Some(0.02)).unwrap();
    }

    pub fn session(&self, id: &str, surface: Surface) {
        let new = NewSession {
            session_id: Some(id.into()),
            surface,
            mode: RunMode::Ask,
            model_profile: "profile-one".into(),
            project_id: Some("project-one".into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        };
        sessions::create(self.ledger(), &new).unwrap();
    }

    /// A run that has begun to work.
    pub fn begin(&self, run: &str, session: &str, goal: &str, above: Option<&str>) {
        self.begin_as(run, session, goal, above, None);
    }

    pub fn begin_as(
        &self,
        run: &str,
        session: &str,
        goal: &str,
        above: Option<&str>,
        origin: Option<OriginId>,
    ) {
        let mut contract = contract(run, session, goal, &[("tests", true)]);
        if above.is_some() {
            contract.editable_scope.clear();
        }
        self.submit(contract, above, origin);
    }

    /// The person brings the files of a run back. The run of that has no tool, and its one check is the person's yes.
    pub fn rewound(&self, run: &str, session: &str, of: &str) {
        let goal = format!("Rewind of run {of}");
        let mut contract = contract(run, session, &goal, &[("tests", true)]);
        contract.editable_scope.clear();
        contract.tool_classes.clear();
        let yes = &mut contract.acceptance_checks[0];
        yes.kind = CheckKind::Person;
        yes.target = "rewind".into();
        self.submit(contract, None, None);
        self.end(run, "succeeded", None);
    }

    /// The person runs a command by themselves (`!`). The run of that has only the shell, and its one check is the end of the command.
    pub fn commanded(&self, run: &str, session: &str, line: &str) {
        self.with_the_shell_alone(run, session, line, "command");
    }

    /// The same run with another check of a person is a task for a model that has only the shell.
    pub fn with_the_shell_alone(&self, run: &str, session: &str, line: &str, target: &str) {
        let mut contract = contract(run, session, &format!("! {line}"), &[("tests", true)]);
        contract.tool_classes = vec![ToolClass::Shell];
        let end = &mut contract.acceptance_checks[0];
        end.kind = CheckKind::Person;
        end.target = target.into();
        self.submit(contract, None, None);
        self.end(run, "succeeded", None);
    }

    fn submit(&self, contract: TaskContract, above: Option<&str>, origin: Option<OriginId>) {
        let run = contract.run_id.0.clone();
        let request = SubmitRun {
            key: key(&format!("cmd-{run}")),
            contract,
            parent_run_id: above.map(str::to_owned),
        };
        runs::submit_from(self.ledger(), request, origin).unwrap();
        self.go(&run, RunState::Queued);
        self.go(&run, RunState::Running);
    }

    pub fn go(&self, run: &str, to: RunState) {
        let step = TransitionRun {
            run_id: run.into(),
            lease_epoch: 0,
            to,
            reason: None,
        };
        runs::transition(self.ledger(), &step).unwrap();
    }

    pub fn event(&self, run: &str, event_type: RunEventType, payload: Value) {
        let request = RunEventRequest {
            key: None,
            run_id: run.into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type,
                payload,
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        };
        runs::append_event(self.ledger(), &request).unwrap();
    }

    pub fn status(&self, run: &str, payload: Value) {
        self.event(run, RunEventType::Status, payload);
    }

    /// A call of a tool that takes a quarter of a second. `end` is the code of its failure.
    pub fn call(
        &self,
        run: &str,
        turn: i64,
        (class, tool): (&str, &str),
        what: &str,
        end: Option<&str>,
    ) {
        self.event(
            run,
            RunEventType::ToolStart,
            json!({"turn": turn, "call": 0, "call_id": "c", "tool": tool, "tool_class": class, "summary": what}),
        );
        self.clock().advance(250);
        let mut result = json!({
            "turn": turn, "call": 0, "call_id": "c", "tool": tool, "ok": end.is_none(), "call_key": hash_of(what)
        });
        if let Some(code) = end {
            result["code"] = json!(code);
            result["failure_key"] = json!(hash_of(code));
        }
        self.event(run, RunEventType::ToolResult, result);
    }

    pub fn end(&self, run: &str, state: &str, reason: Option<&str>) {
        self.end_with(run, state, reason, [900, 100, 50]);
    }

    /// `tokens`: new ones of the question, those that the provider knew, and those of the answer.
    pub fn end_with(&self, run: &str, state: &str, reason: Option<&str>, tokens: [i64; 3]) {
        self.go(run, RunState::Verifying);
        let outcome = if state == "succeeded" {
            "passed"
        } else {
            "failed"
        };
        let mut value = receipt(run, state, reason, &[("tests", outcome)]);
        let [fresh, cached, answer] = tokens;
        value["usage"] = json!({
            "input_uncached_tokens": fresh, "input_cached_tokens": cached, "output_tokens": answer, "cost_usd": 0.02
        });
        let request = FinishRun {
            key: key(&format!("end-{run}")),
            lease_epoch: 0,
            receipt: decode(&value).unwrap(),
        };
        runs::finish(self.ledger(), &request).unwrap();
    }

    pub fn done(&self, run: &str, session: &str, goal: &str) {
        self.begin(run, session, goal, None);
        self.end(run, "succeeded", None);
    }

    pub fn unread(&self) -> Unread {
        observe::unread(self.ledger(), observe::MOST_RUNS).unwrap()
    }

    pub fn only(&self) -> ObservedRun {
        let [run] = self.unread().runs.try_into().unwrap();
        run
    }

    pub fn keep(&self, page: &Unread, events: Vec<NewTelemetry>) {
        let found = Findings {
            after: page.after,
            through: page.through,
            events,
        };
        assert_eq!(observe::keep(self.ledger(), &found).unwrap(), page.through);
    }
}

pub fn ids(page: &Unread) -> Vec<&str> {
    page.runs.iter().map(|run| run.run_id.as_str()).collect()
}
