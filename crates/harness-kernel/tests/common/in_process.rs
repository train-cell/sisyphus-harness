//! A kernel without a socket: the real app and its sessions in the test's own process, driven one line at a time. It
//! reaches what a second process cannot: the free-space limit of the ledger and what a session has to send.

use super::Home;
use harness_kernel::app::App;
use harness_kernel::session::Session;
use harness_kernel::tokens::RunClaims;
use harness_ledger::runs::{self, EventDraft, RunEventRequest};
use harness_protocol::contracts_generated::run_generated::RunEventType;
use serde_json::{Value, json};
use std::sync::Arc;

pub const RUN: &str = "run-followed";

/// A kernel without a socket, with one run.
pub struct World {
    pub app: Arc<App>,
    _home: Home,
}

impl World {
    pub fn new() -> Self {
        let home = Home::new();
        let app = App::open(harness_kernel::home::Home::prepare(&home.path()).expect("the home"))
            .expect("the app opens");
        let world = Self {
            app: Arc::new(app),
            _home: home,
        };
        let mut system = world.session("system.token");
        call(
            &mut system,
            "ledger.session_create",
            json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default",
                "project_id": "proj-alpha"}),
        );
        let example = include_str!(
            "../../../../schemas/examples/run/good/task-contract-question-without-git.json"
        );
        let mut contract =
            serde_json::from_str::<Value>(example).expect("the example is JSON")["value"].take();
        contract["run_id"] = json!(RUN);
        contract["project"]["project_id"] = json!("proj-alpha");
        contract.as_object_mut().unwrap().remove("deadline_utc");
        call(
            &mut system,
            "run.submit",
            json!({"command_id": "cmd-follow", "contract": contract}),
        );
        world
    }

    pub fn session(&self, token: &str) -> Session {
        let text = std::fs::read_to_string(self.app.home.run_dir().join(token)).expect("a token");
        self.with_token(text.trim())
    }

    pub fn with_token(&self, token: &str) -> Session {
        let mut session = Session::new(Arc::clone(&self.app));
        call(
            &mut session,
            "kernel.handshake",
            json!({"protocol": {"major": 1, "minor": 0}, "client_name": "test-client", "client_version": "0.1.0",
                "capabilities": ["kernel"], "session_token": token}),
        );
        session
    }

    /// The worker that was given the run.
    pub fn worker(&self) -> Session {
        self.with_token(&self.app.runs.mint(&RunClaims {
            run_id: RUN.into(),
            project_id: "proj-alpha".into(),
            lease_epoch: 0,
            expires_at: i64::MAX,
        }))
    }

    pub fn append(&self, kind: RunEventType) -> i64 {
        runs::append_event(
            &self.app.ledger,
            &RunEventRequest {
                key: None,
                run_id: RUN.into(),
                lease_epoch: 0,
                draft: EventDraft {
                    event_type: kind,
                    payload: json!({"text": "κάτι έγινε"}),
                    handle: None,
                    correlation_id: None,
                },
                next_state: None,
                state_reason: None,
                effects: Vec::new(),
            },
        )
        .expect("the event")
        .value
        .run_seq
    }

    pub fn cancel(&self) -> i64 {
        let mut owner = self.session("owner.token");
        call(
            &mut owner,
            "run.cancel",
            json!({"command_id": "cmd-end", "run_id": RUN, "reason": "αρκετά"}),
        );
        runs::get(&self.app.ledger, RUN).unwrap().last_seq
    }
}

/// A call that must succeed.
pub fn call(session: &mut Session, method: &str, params: Value) -> Value {
    let request = json!({"jsonrpc": "2.0", "id": "req-1", "method": method, "params": params});
    let reply = session.handle(request.to_string().as_bytes()).message;
    assert!(reply.get("result").is_some(), "{method}: {reply}");
    reply["result"].clone()
}

/// The code of a call that must be refused.
pub fn code(session: &mut Session, method: &str, params: Value) -> String {
    let request = json!({"jsonrpc": "2.0", "id": "req-1", "method": method, "params": params});
    let reply = session.handle(request.to_string().as_bytes()).message;
    reply["error"]["data"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("{method} must be refused: {reply}"))
        .to_owned()
}
