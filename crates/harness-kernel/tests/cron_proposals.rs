//! A job that a run proposes (plan §7.2, H9; M6.5-R31 and R32), over the socket: the owner is asked and nothing is registered; the yes registers
//! exactly the job of the question; a job never makes another one; and no proposed job may do more than the run that proposes it.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::devices::{answer_of, connect, pair_with};
use common::kills::{armed, assert_proof, killed_at_a_fault_point, wait_death};
use common::machine::{
    contract, decision, ok, project, refused, session, start_calm, start_with_vault, submit,
};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;

fn in_hours(hours: i64) -> String {
    let then = time::OffsetDateTime::now_utc() + time::Duration::hours(hours);
    harness_ledger::clock::utc_text(then.unix_timestamp() * 1000)
}

/// The contract of a run of a person that may propose jobs.
fn wide(run: &str, root: &Path) -> Value {
    let caps = json!({"max_tokens": 1000, "max_cost_usd": 1.0});
    let mut contract = contract(run, &format!("sess-{run}"), root.to_str().unwrap(), caps);
    contract["mode"] = json!("accept_edits");
    contract["editable_scope"] = json!(["src"]);
    contract["tool_classes"] = json!(["read", "write", "shell", "cron"]);
    contract
}

fn person(system: &mut Client, run: &str, root: &Path) -> i64 {
    session(system, &format!("sess-{run}"), "tui");
    submit(system, wide(run, root), json!({}))["run"]["lease_epoch"]
        .as_i64()
        .unwrap()
}

/// What a job does, as the scheduler keeps it.
fn task(root: &Path) -> Value {
    json!({
        "format": "cron_blueprint/1", "kind": "task", "goal": "Πες μου τι άλλαξε χθες",
        "project": {"project_id": "proj-alpha", "root": root, "display_name": "Alpha"},
        "mode": "worktree", "model_profile": "route-1", "editable_scope": ["src"], "tool_classes": ["read", "write"],
        "privacy": {"local_only": true, "allowed_providers": []}, "caps": {"max_tokens": 1000, "max_cost_usd": 0.5},
        "acceptance_checks": [{"check_id": "answer", "kind": "person", "description": "read it", "target": "answer",
                               "required": false}],
        "deadline_minutes": 60,
    })
}

fn keep(system: &mut Client, does: &Value) -> Value {
    let bytes = does.to_string();
    let data: String = bytes.bytes().map(|byte| format!("{byte:02x}")).collect();
    let blob = json!({"project_id": "cron", "retention_class": "permanent", "data_hex": data});
    ok(system, "store.put_blob", blob)["sha256"].clone()
}

fn job(system: &mut Client, name: &str, does: &Value) -> Value {
    json!({
        "name": name, "trigger": {"kind": "cron_expression", "expression": "0 9 * * *"}, "timezone": "Europe/Athens",
        "blueprint_sha256": keep(system, does), "missed_run_policy": "run_once", "next_run_utc": in_hours(12),
        "permissions": [{"permission": "fs_read", "scopes": ["."]}, {"permission": "fs_write", "scopes": ["src"]}],
    })
}

fn wish(run: &str, job: &Value) -> Value {
    json!({"run_id": run, "lease_epoch": 0, "job": job})
}

fn answer(question: &Value, is_yes: bool) -> Value {
    let approval = &question["approval"];
    let revision = approval["decision_revision"].as_i64().unwrap();
    decision(&approval["approval_id"], is_yes, revision)
}

fn yes(question: &Value) -> Value {
    answer(question, true)
}

fn no(question: &Value) -> Value {
    answer(question, false)
}

fn jobs(home: &Home) -> Vec<Value> {
    let page = ok(&mut home.owner(), "cron.list", json!({"limit": 50}));
    page["items"].as_array().unwrap().clone()
}

fn waiting(home: &Home) -> usize {
    let open = ok(&mut home.owner(), "trust.approval_list", json!({}));
    open["questions"].as_array().unwrap().len()
}

#[test]
fn a_proposal_registers_nothing_and_the_yes_registers_exactly_the_job_of_the_question() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    assert_eq!(person(&mut system, "run-one", &root), 0);
    let wanted = job(&mut system, "Πρωινή ενημέρωση", &task(&root));
    let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    assert!(jobs(&home).is_empty(), "a proposal is no job");
    // The question says what the owner needs for the answer, and all of it is under its seal.
    let approval = &asked["approval"];
    let summary = approval["summary"].as_str().unwrap();
    for part in [
        "Πρωινή ενημέρωση",
        "0 9 * * *",
        "Europe/Athens",
        "Πες μου τι άλλαξε χθες",
        "it works in a copy",
        "at most 1000 tokens and $0.50 each time",
    ] {
        assert!(summary.contains(part), "{part} in {summary}");
    }
    assert_eq!(
        approval["scopes"],
        json!(["cron_proposal", "fs_read: .", "fs_write: src"])
    );
    assert_eq!(approval["payload"]["run_id"], json!("run-one"));
    assert_eq!(approval["payload"]["does"], task(&root));
    let moment = |text: &Value| {
        let format = &time::format_description::well_known::Rfc3339;
        time::OffsetDateTime::parse(text.as_str().unwrap(), format).unwrap()
    };
    assert_eq!(
        moment(&approval["expires_at_utc"]),
        moment(&wanted["next_run_utc"]),
        "it waits until the first moment"
    );
    // The same wish is the same question.
    let again = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    assert_eq!(again["approval"]["approval_id"], approval["approval_id"]);
    assert_eq!(waiting(&home), 1);
    // The run ends, and the question stays.
    let cancel = json!({"run_id": "run-one", "command_id": "cmd-cancel-1"});
    ok(&mut system, "run.cancel", cancel);
    assert_eq!(waiting(&home), 1);

    ok(&mut home.owner(), "trust.approval_resolve", yes(&asked));
    let made = jobs(&home);
    assert_eq!(made.len(), 1);
    for member in [
        "name",
        "trigger",
        "timezone",
        "blueprint_sha256",
        "permissions",
        "next_run_utc",
        "missed_run_policy",
    ] {
        assert_eq!(made[0][member], wanted[member], "{member}");
    }
    assert_eq!(
        (&made[0]["enabled"], &made[0]["origin_kind"]),
        (&json!(true), &json!("human"))
    );
    assert_eq!(waiting(&home), 0);
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_resolve", yes(&asked)),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(jobs(&home).len(), 1);
}

/// The question may wait a day. The yes is to the job under the rules of the question, so other rules need a new question.
#[test]
fn a_yes_under_other_rules_than_those_of_the_question_registers_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    let wanted = job(&mut system, "Πρωινή ενημέρωση", &task(&root));
    let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"plans\"\ndecision = \"deny\"\nglobs = [\"**/plan.md\"]\n\
         reason = \"r\"\nmatch = [\"src/plan.md\"]\nnot_match = [\"src/a.md\"]\n",
    );
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_resolve", yes(&asked)),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(jobs(&home).is_empty());
    let anew = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    assert_ne!(
        anew["approval"]["approval_id"], asked["approval"]["approval_id"],
        "the rules of now need a question of their own"
    );
    ok(&mut home.owner(), "trust.approval_resolve", yes(&anew));
    assert_eq!(jobs(&home).len(), 1);
}

#[test]
fn a_no_registers_nothing_and_only_the_owner_answers() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    let does = json!({"format": "cron_blueprint/1", "kind": "remind", "text": "Πάρε το φάρμακο"});
    let mut wanted = job(&mut system, "Φάρμακο", &does);
    assert_eq!(
        refused(&mut system, "cron.propose", wish("run-one", &wanted)),
        "ERR_DENIED",
        "a text needs no rights"
    );
    wanted["permissions"] = json!([]);
    wanted["delivery_channel"] = json!("alert-whatsapp");
    let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    assert_eq!(asked["approval"]["scopes"], json!(["cron_proposal"]));
    // What a job says may leave the computer, so the one line of the question names where it goes.
    let summary = asked["approval"]["summary"].as_str().unwrap();
    assert!(summary.contains("goes to alert-whatsapp"), "{summary}");
    // The program that asks is no person, and a person does not ask here: they have `cron.register`.
    assert!(
        system
            .call("trust.approval_resolve", yes(&asked))
            .get("error")
            .is_some()
    );
    let own = home.owner().call("cron.propose", wish("run-one", &wanted));
    assert!(own.get("error").is_some(), "{own}");
    ok(&mut home.owner(), "trust.approval_resolve", no(&asked));
    assert!(jobs(&home).is_empty());
    assert_eq!(waiting(&home), 0);
}

/// A run without a limit may propose a job without one. The line of the question says so, and never that it costs nothing.
#[test]
fn a_job_without_a_limit_is_told_as_one() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    session(&mut system, "sess-run-free", "tui");
    let mut run = wide("run-free", &root);
    run["caps"] = json!({});
    submit(&mut system, run, json!({}));
    let mut does = task(&root);
    does["caps"] = json!({});
    let wanted = job(&mut system, "Χωρίς όριο", &does);
    let asked = ok(&mut system, "cron.propose", wish("run-free", &wanted));
    let summary = asked["approval"]["summary"].as_str().unwrap();
    let limits = "any number of tokens and any price each time";
    assert!(summary.contains(limits), "{summary}");
}

/// What a job may do and what it costs stay when the phone is gone, and a phone shows only the beginning of its task. So the yes to a job that
/// works is given at the computer, as D67 says it of a change with new rights. A text that is only sent needs nothing, and a no is always welcome.
#[test]
fn a_phone_says_yes_to_a_reminder_and_never_to_a_job_that_works() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let (device, token) = pair_with(&home, "Το κινητό μου", json!({"acts_for_owner": true}));
    let mut phone = connect(&home, &token);
    person(&mut system, "run-one", &root);
    let resolve = "trust.approval_resolve";

    // One that has no tool and no right still asks a model each time.
    let mut only_talks = task(&root);
    only_talks["mode"] = json!("plan");
    only_talks["editable_scope"] = json!([]);
    only_talks["tool_classes"] = json!([]);
    let mut talks = job(&mut system, "Ευχή της μέρας", &only_talks);
    talks["permissions"] = json!([]);
    for wanted in [job(&mut system, "Πρωινή ενημέρωση", &task(&root)), talks] {
        let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
        let said = phone.call(resolve, answer_of(&device, &asked));
        let code = &said["error"]["data"]["code"];
        assert_eq!(code, &json!("ERR_ASKS_FOR_RIGHTS"), "{said}");
        let told = said["error"]["message"].as_str().unwrap();
        assert!(told.contains("at the computer only"), "{told}");
        assert!(jobs(&home).is_empty());
        // The question waits on, and the phone may still say no to it.
        assert_eq!(waiting(&home), 1);
        let mut denied = answer_of(&device, &asked);
        denied["decision"] = json!("denied");
        ok(&mut phone, resolve, denied);
        assert_eq!(waiting(&home), 0);
        assert!(jobs(&home).is_empty());
    }

    let does = json!({"format": "cron_blueprint/1", "kind": "remind", "text": "Πάρε το φάρμακο"});
    let mut reminder = job(&mut system, "Φάρμακο", &does);
    reminder["permissions"] = json!([]);
    let asked = ok(&mut system, "cron.propose", wish("run-one", &reminder));
    ok(&mut phone, resolve, answer_of(&device, &asked));
    assert_eq!(jobs(&home).len(), 1);
}

/// The owner hears of a job on the day on which it was wanted: a question about one that begins next week does not wait until then. And nobody
/// proposes in the name of a run that has ended.
#[test]
fn a_question_waits_a_day_at_most_and_a_run_that_has_ended_asks_none() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    let mut wanted = job(&mut system, "Του χρόνου", &task(&root));
    wanted["next_run_utc"] = json!(in_hours(24 * 5));
    let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
    let until = asked["approval"]["expires_at_utc"].as_str().unwrap();
    // The same form of a time, so the order of the letters is the order of the moments. An hour is more than any clock here is wrong.
    assert!(until < in_hours(25).as_str(), "{until}");
    assert!(until > in_hours(23).as_str(), "{until}");

    let cancel = json!({"command_id": "cmd-stop", "run_id": "run-one", "reason": "user_cancelled"});
    ok(&mut system, "run.cancel", cancel);
    let later = job(&mut system, "Αργά", &task(&root));
    assert_eq!(
        refused(&mut system, "cron.propose", wish("run-one", &later)),
        "ERR_INVALID_TRANSITION"
    );
    assert_eq!(waiting(&home), 1);
}

#[test]
fn a_job_and_whoever_works_for_it_propose_no_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let wanted = job(&mut system, "νέα", &task(&root));
    session(&mut system, "sess-run-job", "cron");
    submit(
        &mut system,
        wide("run-job", &root),
        json!({"origin_id": "cron_run"}),
    );
    session(&mut system, "sess-run-helper", "tui");
    let mut helper = wide("run-helper", &root);
    helper["editable_scope"] = json!([]);
    submit(&mut system, helper, json!({"parent_run_id": "run-job"}));
    session(&mut system, "sess-run-trial", "eval");
    submit(&mut system, wide("run-trial", &root), json!({}));
    // Whatever a run says of itself: the session in which it is, and the run above it, say it too.
    session(&mut system, "sess-run-pretends", "cron");
    submit(
        &mut system,
        wide("run-pretends", &root),
        json!({"origin_id": "user"}),
    );
    session(&mut system, "sess-run-below", "tui");
    let mut below = wide("run-below", &root);
    below["editable_scope"] = json!([]);
    let says_user = json!({"parent_run_id": "run-job", "origin_id": "user"});
    submit(&mut system, below, says_user);
    for run in [
        "run-job",
        "run-helper",
        "run-trial",
        "run-pretends",
        "run-below",
    ] {
        let code = refused(&mut system, "cron.propose", wish(run, &wanted));
        assert_eq!(code, "ERR_DENIED", "{run}");
    }
    assert_eq!(waiting(&home), 0);
    assert!(jobs(&home).is_empty());
}

#[test]
fn a_proposed_job_may_do_nothing_that_the_run_may_not() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    let changed = |path: &[&str], value: Value| {
        let mut does = task(&root);
        let (last, above) = path.split_last().unwrap();
        above.iter().fold(&mut does, |at, name| &mut at[*name])[*last] = value;
        does
    };
    let wider = [
        (
            "places",
            changed(&["editable_scope"], json!(["src", "docs"])),
        ),
        ("everywhere", changed(&["editable_scope"], json!(["."]))),
        (
            "tools",
            changed(&["tool_classes"], json!(["read", "network"])),
        ),
        ("jobs", changed(&["tool_classes"], json!(["read", "cron"]))),
        (
            "computer",
            changed(&["privacy", "local_only"], json!(false)),
        ),
        (
            "provider",
            changed(&["privacy", "allowed_providers"], json!(["elsewhere"])),
        ),
        ("tokens", changed(&["caps", "max_tokens"], json!(1001))),
        ("no limit", changed(&["caps"], json!({"max_cost_usd": 0.5}))),
        ("money", changed(&["caps", "max_cost_usd"], json!(1.5))),
        ("project", changed(&["project", "root"], json!(home.path()))),
        ("mode", changed(&["mode"], json!("sandbox_eval"))),
        ("in place", changed(&["mode"], json!("accept_edits"))),
        ("form", changed(&["format"], json!("cron_blueprint/2"))),
        ("kind", changed(&["kind"], json!("shell"))),
    ];
    for (what, does) in &wider {
        let wanted = job(&mut system, what, does);
        let answer = system.call("cron.propose", wish("run-one", &wanted));
        assert!(answer.get("error").is_some(), "{what}: {answer}");
    }
    assert_eq!(waiting(&home), 0);
    // A run that only looks proposes nothing, and neither does one without the tools for it.
    for (run, member, value) in [
        ("run-plan", "mode", json!("plan")),
        ("run-none", "tool_classes", json!(["read", "write"])),
    ] {
        session(&mut system, &format!("sess-{run}"), "tui");
        let mut contract = wide(run, &root);
        contract["editable_scope"] = json!([]);
        contract[member] = value;
        submit(&mut system, contract, json!({}));
        let wanted = job(&mut system, "όπως είναι", &task(&root));
        assert_eq!(
            refused(&mut system, "cron.propose", wish(run, &wanted)),
            "ERR_DENIED",
            "{run}"
        );
    }
    // The same without the change that made it wider is asked.
    let wanted = job(&mut system, "όπως είναι", &task(&root));
    ok(&mut system, "cron.propose", wish("run-one", &wanted));
}

/// A run that works in a copy proposes jobs for the project itself, with the places that it may change itself.
#[test]
fn a_run_in_a_copy_proposes_a_job_for_the_project_and_not_for_the_copy() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let copy = home.path().parent().unwrap().join("copy");
    std::fs::create_dir(&copy).unwrap();
    let copy = copy.canonicalize().unwrap();
    let place = json!({
        "session_id": "sess-run-copy", "surface": "tui", "mode": "worktree", "model_profile": "m",
        "project_id": "proj-alpha", "repo_root": root, "worktree_path": copy, "git_branch": "work",
    });
    ok(&mut system, "ledger.session_create", place);
    let mut contract = wide("run-copy", &copy);
    contract["mode"] = json!("worktree");
    submit(&mut system, contract, json!({}));
    let mut elsewhere = task(&root);
    elsewhere["project"]["root"] = json!(copy);
    let wanted = job(&mut system, "στο αντίγραφο", &elsewhere);
    assert_eq!(
        refused(&mut system, "cron.propose", wish("run-copy", &wanted)),
        "ERR_DENIED"
    );
    let wanted = job(&mut system, "στο έργο", &task(&root));
    let asked = ok(&mut system, "cron.propose", wish("run-copy", &wanted));
    assert_eq!(asked["approval"]["target"], json!(root));
    ok(&mut home.owner(), "trust.approval_resolve", yes(&asked));
    assert_eq!(jobs(&home).len(), 1);
}

#[test]
fn what_the_ledger_would_refuse_is_refused_before_anybody_is_asked() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    let good = job(&mut system, "Μία", &task(&root));
    let mut made = good.clone();
    made["origin_kind"] = json!("human");
    made["name"] = json!("Υπάρχει");
    ok(&mut home.owner(), "cron.register", made);
    let with = |name: &str, value: Value| {
        let mut wanted = good.clone();
        wanted[name] = value;
        wanted
    };
    for (what, wanted) in [
        ("name taken", with("name", json!("Υπάρχει"))),
        ("name", with("name", json!("δύο\nγραμμές"))),
        ("trigger", with("trigger", json!({"kind": "sometimes"}))),
        ("moment over", with("next_run_utc", json!(in_hours(-1)))),
        ("moment", with("next_run_utc", json!("tomorrow"))),
        (
            "description",
            with("blueprint_sha256", json!("ab".repeat(32))),
        ),
        (
            "right",
            with(
                "permissions",
                json!([{"permission": "everything", "scopes": ["."]}]),
            ),
        ),
        ("more", with("origin_kind", json!("human"))),
    ] {
        let answer = system.call("cron.propose", wish("run-one", &wanted));
        assert!(answer.get("error").is_some(), "{what}: {answer}");
    }
    let mut late = wish("run-one", &good);
    late["lease_epoch"] = json!(7);
    assert_eq!(
        refused(&mut system, "cron.propose", late),
        "ERR_STALE_LEASE"
    );
    assert_eq!(waiting(&home), 0);

    // The name is given to another job while the owner thinks about it: the yes makes no second one of that name.
    let asked = ok(&mut system, "cron.propose", wish("run-one", &good));
    let mut other = good.clone();
    other["origin_kind"] = json!("human");
    ok(&mut home.owner(), "cron.register", other);
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_resolve", yes(&asked)),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(jobs(&home).len(), 2);
}

/// A question goes to a phone and stays in the ledger, so a stored secret in a job is refused, wherever it stands in it.
#[test]
fn a_job_in_which_a_stored_secret_stands_is_never_written_down() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    // Made here, so that no secret stands in a file.
    let secret = ["ghp_", &"Ab3".repeat(9)].concat();
    let set = json!({"name": "api-key", "value": secret});
    ok(&mut home.owner(), "trust.secret_set", set);
    let mut told = task(&root);
    told["goal"] = json!(format!("Ρώτα τον διακομιστή με το κλειδί {secret}"));
    let in_goal = job(&mut system, "Ερώτηση", &told);
    let in_name = job(&mut system, &format!("Με {secret}"), &task(&root));
    for wanted in [&in_goal, &in_name] {
        let error = system.call("cron.propose", wish("run-one", wanted))["error"].clone();
        let told = error["message"].as_str().unwrap();
        assert!(told.contains("a stored secret stands in the job"), "{told}");
        assert!(!told.contains(&secret), "the refusal shows it");
    }
    assert_eq!(waiting(&home), 0);
    assert!(jobs(&home).is_empty());
    // The same job without it is asked.
    let good = job(&mut system, "Ερώτηση", &task(&root));
    ok(&mut system, "cron.propose", wish("run-one", &good));
    assert_eq!(waiting(&home), 1);
}

#[test]
fn a_run_cannot_bury_the_owner_in_proposals() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    person(&mut system, "run-one", &root);
    for number in 0..8 {
        let wanted = job(&mut system, &format!("νούμερο {number}"), &task(&root));
        ok(&mut system, "cron.propose", wish("run-one", &wanted));
    }
    let wanted = job(&mut system, "μία ακόμα", &task(&root));
    assert_eq!(
        refused(&mut system, "cron.propose", wish("run-one", &wanted)),
        "ERR_DENIED"
    );
    assert_eq!(waiting(&home), 8);
}

/// The answer and the job are one step: whatever moment the kernel dies in, there is a yes with its job or neither.
#[test]
fn a_kernel_that_is_killed_while_the_yes_is_written_has_the_job_once_or_not_at_all() {
    for (point, begun) in [
        ("kernel.guarded_intent.after_intent", 0),
        ("kernel.guarded_intent.after_act", 1),
    ] {
        let home = Home::new();
        let mut kernel = start_with_vault(&home, &[]);
        let mut system = home.system();
        let root = project(&home);
        person(&mut system, "run-one", &root);
        let wanted = job(&mut system, "Πρωινή ενημέρωση", &task(&root));
        let asked = ok(&mut system, "cron.propose", wish("run-one", &wanted));
        drop(system);
        assert_eq!(kernel.stop(), Some(0));

        let marker = home.marker("marker");
        let fault = armed(point);
        let mut doomed = start_with_vault(
            &home,
            &[
                ("HARNESS_FAULT", &fault),
                ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
            ],
        );
        let mut given = yes(&asked);
        given["command_id"] = json!("cmd-yes");
        let method = "trust.approval_resolve";
        let call = json!({"jsonrpc": "2.0", "id": "armed", "method": method, "params": given});
        let mut owner = home.owner();
        owner.send_raw(&call.to_string());
        assert!(owner.read_raw().is_none(), "{point}: an answer");
        let pid = doomed.child.id();
        assert!(killed_at_a_fault_point(wait_death(&mut doomed)), "{point}");
        assert_proof(&marker, point, pid);

        let _next = start_with_vault(&home, &[]);
        assert_eq!(jobs(&home).len(), begun, "{point}");
        // The owner sends the same answer once more, and hears what has come of it.
        let said = ok(&mut home.owner(), method, given);
        assert_eq!(said["status"], json!("approved"), "{point}");
        assert_eq!(jobs(&home).len(), 1, "{point}");
    }
}
