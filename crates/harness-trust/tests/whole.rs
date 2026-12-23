//! The whole way of one command, as the kernel goes it: judged, asked about, answered, used once, run, and its output cleaned.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use harness_protocol::contracts_generated::eval_generated::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalKind, ApprovalScope,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, Principal, SemVer};
use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::approvals::{
    Action, ApprovalKey, Approvals, Decider, Effect, MemoryApprovals, MemoryDevices, Sealed,
};
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Answerer, Decision, Engine, Request, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use harness_trust::sandbox::{End, Outcome, Sandbox, Stop};
use harness_trust::secrets::{MemoryStore, Secret, SecretName, SecretStore, redactor};
use harness_trust::{Code, Result};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

const NOW: i64 = 1_767_323_045_000;

struct Kernel {
    _folder: tempfile::TempDir,
    project: PathBuf,
    engine: Engine,
    approvals: Approvals,
    rows: Arc<MemoryApprovals>,
    secrets: MemoryStore,
}

fn kernel() -> Kernel {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().canonicalize().unwrap().join("έργο");
    fs::create_dir_all(project.join("src")).unwrap();
    fs::write(project.join("notes.md"), "planted\n").unwrap();
    let rights = RunRights {
        mode: RunMode::Ask,
        tool_classes: serde_json::from_value(json!(["shell"])).unwrap(),
        editable_scope: vec!["src".to_owned()],
        organ: None,
    };
    let engine = Engine::new(
        PathGuard::new(&project).unwrap(),
        vec![RuleSet::built_in().clone()],
        rights,
    )
    .unwrap();
    let secrets = MemoryStore::default();
    let rows = Arc::new(MemoryApprovals::default());
    let approvals = Approvals::new(
        rows.clone(),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&secrets).unwrap(),
    );
    Kernel {
        _folder: folder,
        project,
        engine,
        approvals,
        rows,
        secrets,
    }
}

fn person() -> Principal {
    serde_json::from_value(json!({"kind": "owner", "id": "owner"})).unwrap()
}

impl Kernel {
    /// The action as it is at this moment. The kernel builds it twice.
    fn action(&self, request: &Value) -> Action {
        let payload: Map<String, Value> = request.as_object().unwrap().clone();
        Action {
            session_id: Id("s1".to_owned()),
            project_id: Id("p1".to_owned()),
            run_id: Some(Id("r1".to_owned())),
            kind: ApprovalKind::ToolExec,
            ring: self.judged(request).1.ring,
            summary: "Τρέχει μια εντολή στο έργο".to_owned(),
            payload,
            principal: Id("owner".to_owned()),
            grant_id: None,
            target: "shell".to_owned(),
            scopes: vec![ApprovalScope("src".to_owned())],
            policy_version: SemVer(self.engine.policy_version().to_owned()),
            base_revision: None,
            eval_receipt_sha256: None,
            critic_receipt_sha256: None,
            issuer: serde_json::from_value(json!({"kind": "worker", "id": "w1"})).unwrap(),
        }
    }

    fn judged(&self, request: &Value) -> (Request, Decision) {
        let request = Request::parse(request).unwrap();
        let decision = self.engine.check(&request);
        (request, decision)
    }

    fn yes(&self, record: &Sealed) -> Sealed {
        let decision = ApprovalDecision {
            approval_id: record.approval_id.clone(),
            decision: ApprovalDecisionKind::Approved,
            short_code: None,
            decided_by: person(),
            decided_by_surface: serde_json::from_value(json!("tui")).unwrap(),
            decision_revision: record.decision_revision,
            decided_utc: record.created_at.clone(),
        };
        let decider = Decider {
            principal: person(),
            grant_id: None,
        };
        self.approvals.decide(&decider, &decision, NOW).unwrap()
    }

    /// Uses the yes and runs the command. Nothing runs when the approval is not good.
    fn run(&self, approval: &Sealed, request: &Value) -> Result<Outcome> {
        let effect = Effect {
            command_id: Id("c1".to_owned()),
            kind: "sandbox_run".to_owned(),
            value: request.clone(),
        };
        self.approvals.consume(
            &approval.approval_id,
            &self.action(request),
            effect,
            NOW + 1000,
        )?;
        let (request, decision) = self.judged(request);
        let spec = self
            .engine
            .sandbox_spec(&request, decision.answered(Answerer::Person, true))?;
        Sandbox::of_this_machine(common::warden())?.run(&spec, &Stop::default())
    }
}

#[test]
fn one_command_goes_the_whole_way() {
    let kernel = kernel();
    let token = SecretName::new("token").unwrap();
    let value: String = (0..24).map(|number| char::from(b'a' + number)).collect();
    kernel
        .secrets
        .set(&token, Secret::new(value.clone().into_bytes()).unwrap())
        .unwrap();
    // What the text of a command shows is refused at once, and nobody is asked.
    let open = json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": "echo x > notes.md"}});
    assert_eq!(kernel.judged(&open).1.verdict, Verdict::Deny);
    // A script does not show what it writes.
    let script = format!("echo γεια > src/new.txt\necho changed > notes.md\necho {value}\n");
    fs::write(kernel.project.join("src/step.sh"), script).unwrap();
    let text = "sh src/step.sh";
    let request =
        json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}});

    // Without an answer there are no settings to run with.
    let (parsed, decision) = kernel.judged(&request);
    assert_eq!(decision.verdict, Verdict::Ask, "{decision:?}");
    assert_eq!(
        kernel
            .engine
            .sandbox_spec(&parsed, decision)
            .unwrap_err()
            .code(),
        Code::ApprovalRequired
    );

    let question = kernel
        .approvals
        .create(&kernel.action(&request), NOW, Duration::from_secs(600))
        .unwrap();
    assert_eq!(
        kernel.run(&question.record, &request).unwrap_err().code(),
        Code::ApprovalRequired
    );
    let approved = kernel.yes(&question.record);
    // The model changes the command after the yes.
    let mut other = request.clone();
    other["command"] = json!({"shell": "echo other > src/new.txt"});
    assert_eq!(
        kernel.run(&approved, &other).unwrap_err().code(),
        Code::ApprovalDrift
    );
    assert!(!kernel.project.join("src/new.txt").exists() && kernel.rows.effects().is_empty());

    let outcome = kernel.run(&approved, &request).unwrap();
    assert!(matches!(outcome.end, End::Exited(_)), "{outcome:?}");
    assert_eq!(
        fs::read_to_string(kernel.project.join("src/new.txt")).unwrap(),
        "γεια\n"
    );
    // The yes was for the scope of the run, and the sandbox holds it.
    assert_eq!(
        fs::read_to_string(kernel.project.join("notes.md")).unwrap(),
        "planted\n"
    );
    assert_eq!(kernel.rows.effects().len(), 1);
    // The output of the command had the secret. What goes on does not.
    let output = String::from_utf8(outcome.stdout.clone()).unwrap();
    assert!(output.contains(&value));
    let redactor = redactor(&kernel.secrets, &[token]).unwrap();
    assert_eq!(redactor.text(&output), output.replace(&value, "***"));

    fs::remove_file(kernel.project.join("src/new.txt")).unwrap();
    assert_eq!(
        kernel.run(&approved, &request).unwrap_err().code(),
        Code::CommandConflict
    );
    assert!(!kernel.project.join("src/new.txt").exists());
}
