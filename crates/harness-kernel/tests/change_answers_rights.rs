//! A change that asks for a right which the live version does not have is decided at the computer only (decision D67). The kernel measures it
//! from the files of both versions, and no word of a row or of the gate counts.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{File, written};
use common::devices::{answer_with_code, connect, pair_with};
use common::evolving::{Lab, code_of};
use common::in_process::{call, code};
use common::machine::{decision, ok};
use harness_kernel::app::App;
use harness_kernel::change_answers::action_of;
use harness_kernel::home::Home;
use harness_kernel::rollout::Way;
use harness_kernel::secret_place::Kind;
use harness_kernel::session::Session;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

const ASK: &str = "promotion.ask_owner";
const RESOLVE: &str = "trust.approval_resolve";
const REJECT: &str = "promotion.reject";
const UNDO: &str = "promotion.roll_back";
const HERE: &str = "ERR_ASKS_FOR_RIGHTS";
const SKILL: &str = "---\nname: finder\ndescription: Βρίσκει αρχεία.\n---\nLook first.\n";

/// A new part with these files, which the gate has accepted and left to the owner.
fn waiting(lab: &mut Lab, id: &str, (kind, ring): (&str, &str), files: &[File<'_>]) {
    let part = format!("part.{id}");
    let mut wish = lab.wish_as(id, &part, kind, ring, id);
    let manifest = written(&lab.home, &part, kind, ring, files);
    wish["sha256"] = manifest["sha256"].clone();
    let stage = json!({"candidate": part, "manifest": manifest});
    ok(&mut lab.system, "store.stage_candidate", stage);
    ok(&mut lab.system, "promotion.propose", wish);
    if ring == "ring_2b" {
        // The kit gives this receipt to a real one.
        let receipt = "d".repeat(64);
        lab.raw(&format!(
            "UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}' WHERE candidate_id = '{id}'"
        ));
    }
    lab.decide(id, "accept", "owner", 0.0);
    let story = lab.step("promotion.start_shadow", id);
    assert_eq!(story["status"], "awaiting_approval", "{story}");
}

fn asked(lab: &Lab) -> i64 {
    lab.count("SELECT count(*) FROM pending_approvals")
}

/// A device that acts for the owner: its ID and its token.
fn phone(lab: &Lab) -> (String, String) {
    pair_with(&lab.home, "Το κινητό μου", json!({"acts_for_owner": true}))
}

#[test]
fn a_change_with_new_rights_is_no_question_for_a_phone() {
    let secret = format!("word-{}", "q8".repeat(12));
    let settings = format!(r#"{{"env":{{"API_KEY":"{secret}"}}}}"#);
    let skill = |more: &str| SKILL.replace("---\nLook", &format!("{more}---\nLook"));
    let with_tools = skill("allowed-tools: bash\n");
    let with_address = format!("{SKILL}See https://files.example/list.\n");
    let hook = r#"{"command":["sh","guard.sh"],"event":"PreToolUse","hook_id":"guard"}"#;
    type Row<'a> = (&'a str, (&'a str, &'a str), Vec<File<'a>>, &'a str);
    let rows: Vec<Row<'_>> = vec![
        (
            "tools",
            ("skill", "ring_2a"),
            vec![("SKILL.md", &with_tools)],
            "allowed-tools: bash",
        ),
        (
            "network",
            ("skill", "ring_2a"),
            vec![("SKILL.md", &with_address)],
            "address: files.example",
        ),
        (
            "command",
            ("skill", "ring_2b"),
            vec![("SKILL.md", SKILL), ("scripts/find.sh", "echo 1\n")],
            "runs: scripts/find.sh",
        ),
        (
            "secrets",
            ("prompt_module", "ring_2a"),
            vec![("RULE.md", "Α\n"), ("settings.json", &settings)],
            "/env/API_KEY",
        ),
        (
            "files",
            ("mcp_policy", "ring_2b"),
            vec![("policy.json", r#"{"write":["docs"]}"#)],
            "/write/0: docs",
        ),
        (
            "starts",
            ("hook", "ring_2b"),
            vec![("hook.json", hook)],
            "/command/0: sh",
        ),
    ];
    let mut lab = Lab::in_its_first_state();
    let (device_id, token) = phone(&lab);
    let mut device = connect(&lab.home, &token);
    for (id, kind, files, right) in &rows {
        waiting(&mut lab, id, *kind, files);
        let answer = lab.try_step(ASK, id);
        assert_eq!(code_of(&answer), HERE, "{id}: {answer}");
        let said = answer["error"]["message"].as_str().unwrap();
        assert!(said.contains(right), "{id}: {said}");
        assert!(!said.contains(&secret), "{id}: {said}");
        // The change still waits, and nobody was asked.
        assert_eq!(
            (lab.status(id).as_str(), asked(&lab)),
            ("awaiting_approval", 0)
        );
    }
    // The owner says yes at the computer, and the phone says no and takes back.
    assert_eq!(lab.approve("tools")["status"], "approved");
    let no = json!({"command_id": "no", "candidate_id": "network", "reason": "Όχι"});
    assert_eq!(ok(&mut device, REJECT, no)["status"], "rejected");
    let undo = json!({"command_id": "undo", "candidate_id": "tools", "reason": "Πίσω"});
    assert_eq!(ok(&mut device, UNDO, undo)["status"], "rolled_back");
    // A new part that asks for nothing is a question like before.
    waiting(
        &mut lab,
        "plain",
        ("skill", "ring_2a"),
        &[("SKILL.md", SKILL)],
    );
    let question = lab.step(ASK, "plain");
    let mut yes = answer_with_code(&device_id, &question);
    yes["command_id"] = json!("yes");
    assert_eq!(ok(&mut device, RESOLVE, yes)["status"], "approved");
    assert_eq!(lab.status("plain"), "approved");
}

/// Neither the summary that a person reads nor the word of the gate says that there is a right. Only the files do.
#[test]
fn a_row_that_leaves_the_rights_out_changes_nothing() {
    let mut lab = Lab::in_its_first_state();
    let with_tools = SKILL.replace("---\nLook", "allowed-tools: bash\n---\nLook");
    waiting(
        &mut lab,
        "quiet",
        ("skill", "ring_2a"),
        &[("SKILL.md", &with_tools)],
    );
    lab.raw("UPDATE evolution_candidates SET summary_json = json_set(summary_json, '$.asks_for', json('[]')) WHERE candidate_id = 'quiet'");
    assert_eq!(lab.step_refused(ASK, "quiet"), HERE);
}

/// A question of a kernel that did not know the rule yet. A device has no yes to it any more, and everything else of it goes on.
#[test]
fn a_question_from_before_has_no_yes_of_a_phone() {
    let mut lab = Lab::in_its_first_state();
    let with_tools = SKILL.replace("---\nLook", "allowed-tools: bash\n---\nLook");
    let and_words = with_tools.replace("Look first", "Ask first");
    let kind = ("skill", "ring_2a");
    waiting(&mut lab, "cand-1", kind, &[("SKILL.md", &with_tools)]);
    waiting(&mut lab, "cand-2", kind, &[("SKILL.md", &and_words)]);
    let (device_id, token) = phone(&lab);
    lab.kernel.stop();
    let home = Home::prepare(&lab.home.path()).unwrap();
    let passphrase = Some(lab.home.marker("passphrase"));
    let app = Arc::new(App::open_with(home, Kind::Vault, passphrase).unwrap());
    let approvals = app.trust.approvals().unwrap();
    let day = Duration::from_secs(24 * 3600);
    let questions = ["cand-1", "cand-2"].map(|id| {
        let action = action_of(&app, &Way::of(&app, id).unwrap()).unwrap();
        let question = approvals.create(&action, app.ledger.now_ms(), day).unwrap();
        json!({"approval": question.record.record, "short_code": question.short_code})
    });
    let owner_token = std::fs::read_to_string(app.home.run_dir().join("owner.token")).unwrap();
    let mut owner = said_hello(&app, owner_token.trim());
    let mut device = said_hello(&app, &token);
    let status = |id: &str| {
        lab.word(&format!(
            "SELECT status FROM evolution_candidates WHERE candidate_id = '{id}'"
        ))
    };
    for question in &questions {
        let yes = answer_with_code(&device_id, question);
        assert_eq!(code(&mut device, RESOLVE, yes), HERE);
    }
    assert_eq!(
        (status("cand-1"), status("cand-2")),
        ("awaiting_approval".into(), "awaiting_approval".into())
    );
    // It still waits, so the phone can say no to the one, and the owner yes to the other at the computer.
    let open = call(&mut owner, "trust.approval_list", json!({}));
    assert_eq!(open["questions"].as_array().unwrap().len(), 2, "{open}");
    let mut no = answer_with_code(&device_id, &questions[0]);
    no["decision"] = json!("denied");
    assert_eq!(call(&mut device, RESOLVE, no)["status"], "denied");
    let yes = decision(&questions[1]["approval"]["approval_id"], true, 0);
    assert_eq!(call(&mut owner, RESOLVE, yes)["status"], "approved");
    assert_eq!(
        (status("cand-1"), status("cand-2")),
        ("rejected".into(), "approved".into())
    );
}

fn said_hello(app: &Arc<App>, token: &str) -> Session {
    let mut session = Session::new(Arc::clone(app));
    let hello = json!({"protocol": {"major": 1, "minor": 0}, "client_name": "test-client", "client_version": "0.1.0",
        "capabilities": ["kernel"], "session_token": token});
    let _: Value = call(&mut session, "kernel.handshake", hello);
    session
}
