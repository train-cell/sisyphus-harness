//! Questions for a person over the socket (plan Appendix B, "Approvals and guards"): who can answer, what an answer is about, and what
//! becomes of a record that somebody changed.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    ask, assert_unchanged, decision, ok, project, refused, run_in, shell, start_calm,
    start_with_vault, state,
};
use common::{Client, Home};
use serde_json::{Value, json};
use std::sync::Barrier;

const RUN: &str = "run-1";

fn questions(client: &mut Client) -> Value {
    ok(client, "run.review", json!({"run_id": RUN}))["approvals"].clone()
}

#[test]
fn a_question_shows_the_exact_command_and_is_asked_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let command = "sh φτιάξε.sh --όλα\u{202e}; cp a b";
    let question = ask(&mut system, "cmd-1", RUN, lease, command);
    let record = &question["approval"];
    let summary = record["summary"].as_str().unwrap();
    assert!(
        summary.contains("φτιάξε.sh --όλα\\u{202e}; cp a b"),
        "{summary}"
    );
    assert_eq!(record["payload"]["request"], shell(command));
    assert_eq!(
        (
            &record["status"],
            &record["principal"],
            &record["issuer"]["kind"]
        ),
        (&json!("pending"), &json!("owner"), &json!("system"))
    );
    // A repeat, and the same question under another number.
    for id in ["cmd-1", "cmd-2"] {
        assert_eq!(ask(&mut system, id, RUN, lease, command), question, "{id}");
    }
    let shown = questions(&mut system);
    assert_eq!(shown["questions"], json!([question]));
    let other = ask(&mut system, "cmd-3", RUN, lease, "cp a c");
    assert_ne!(other["approval"]["approval_id"], record["approval_id"]);
    assert_eq!(
        questions(&mut system)["questions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn only_what_the_rules_ask_about_becomes_a_question() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let value = format!("{}{}", "sk-example-", "q9".repeat(12));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": value}),
    );
    let before = state(&home);
    let wish = |request: Value| json!({"command_id": "cmd-1", "run_id": RUN, "lease_epoch": lease, "request": request});
    let with = |name: &str, value: Value| {
        let mut wish = wish(shell("cp a b"));
        wish[name] = value;
        wish
    };
    let write = json!({"permission": "fs_write", "tool_class": "write", "paths": ["src/a"]});
    // No part of it is long enough to be known by itself.
    let mut parts = vec!["cp"];
    parts.extend(
        (0..value.len())
            .step_by(3)
            .map(|at| &value[at..value.len().min(at + 3)]),
    );
    let parts =
        json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": parts}});
    for (wrong, code) in [
        (wish(shell("ls -la")), "ERR_CONTRACT_RULE"),
        (
            wish(shell("cat ../../elsewhere; sudo rm -rf /")),
            "ERR_DENIED",
        ),
        (wish(write), "ERR_CONTRACT_RULE"),
        (wish(json!("cp a b")), "ERR_DENIED"),
        (wish(shell(&format!("cp a {value}"))), "ERR_DENIED"),
        (wish(parts), "ERR_DENIED"),
        (with("lease_epoch", json!(lease + 1)), "ERR_STALE_LEASE"),
        (with("wall_ms", json!(0)), "ERR_SCHEMA_RANGE"),
        (with("wall_ms", json!(86_400_000)), "ERR_SCHEMA_RANGE"),
        (with("life_ms", json!(0)), "ERR_SCHEMA_RANGE"),
        (
            with("life_ms", json!(8 * 24 * 3_600_000_i64)),
            "ERR_SCHEMA_RANGE",
        ),
        (with("device_id", json!("dev_unknown")), "ERR_NOT_FOUND"),
        (with("run_id", json!("run-unknown")), "ERR_NOT_FOUND"),
        (with("mode", json!("worktree")), "ERR_SCHEMA_UNKNOWN_FIELD"),
    ] {
        let answer = system.call("trust.approval_create", wrong.clone());
        assert_eq!(
            answer["error"]["data"]["code"],
            json!(code),
            "{wrong} {answer}"
        );
        assert!(!answer.to_string().contains(&value), "{answer}");
    }
    assert_eq!(
        refused(
            &mut home.owner(),
            "trust.approval_create",
            wish(shell("cp a b"))
        ),
        "ERR_DENIED"
    );
    assert_unchanged(&home, &before);
}

#[test]
fn a_review_shows_the_questions_of_its_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let other = run_in(&mut system, "run-other", &root, "ask");
    let own = ask(&mut system, "cmd-1", RUN, lease, "cp a b");
    let foreign = ask(&mut system, "cmd-2", "run-other", other, "cp c d");
    assert_eq!(questions(&mut system)["questions"], json!([own]));
    let review = ok(&mut system, "run.review", json!({"run_id": "run-other"}));
    assert_eq!(review["approvals"]["questions"], json!([foreign]));
}

#[test]
fn a_person_finds_every_open_question_and_every_run_without_their_ids() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let mut owner = home.owner();
    let nothing = json!({"questions": [], "tampered": [], "fault": null});
    assert_eq!(ok(&mut owner, "trust.approval_list", json!({})), nothing);
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let other = run_in(&mut system, "run-other", &root, "ask");
    let first = ask(&mut system, "cmd-1", RUN, lease, "cp a b");
    let second = ask(&mut system, "cmd-2", "run-other", other, "cp c d");
    let open = ok(&mut owner, "trust.approval_list", json!({}));
    let mut found = open["questions"].as_array().unwrap().clone();
    found.sort_by_key(|one| one["approval"]["payload"].to_string());
    assert_eq!(found, [first.clone(), second]);
    // What was answered waits for nobody.
    ok(
        &mut owner,
        "trust.approval_resolve",
        decision(&first["approval"]["approval_id"], false, 0),
    );
    let left = ok(&mut owner, "trust.approval_list", json!({}));
    assert_eq!(left["questions"].as_array().unwrap().len(), 1);
    // Whoever speaks for one project hears nothing of another one.
    let of = |project: &str| {
        let caller =
            json!({"principal": {"kind": "system", "id": "system"}, "project_id": project});
        json!({"jsonrpc": "2.0", "id": project, "method": "trust.approval_list", "params": {}, "caller": caller})
    };
    let project_id = left["questions"][0]["approval"]["project_id"].as_str();
    let mine = system.call_with(of(project_id.unwrap()));
    assert_eq!(mine["result"], left);
    assert_eq!(system.call_with(of("proj-beta"))["result"], nothing);
    // And neither does what a run has asked that is over.
    ok(
        &mut owner,
        "run.cancel",
        json!({"run_id": "run-other", "command_id": "cmd-3", "reason": "user_cancelled"}),
    );
    assert_eq!(ok(&mut owner, "trust.approval_list", json!({})), nothing);
    let review = ok(&mut owner, "run.review", json!({"run_id": "run-other"}));
    assert_eq!(review["approvals"]["questions"], json!([]));

    let runs = ok(&mut owner, "run.list", json!({}));
    let ids: Vec<&Value> = runs["runs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|run| &run["run_id"])
        .collect();
    assert_eq!(ids, [&json!("run-other"), &json!(RUN)]);
    assert!(runs["runs"][0].get("contract").is_none());
    assert_eq!(
        refused(&mut owner, "run.list", json!({"limit": 0})),
        "ERR_SCHEMA_RANGE"
    );
    let ended = ok(&mut owner, "run.list", json!({"open": false}));
    assert_eq!(ended["runs"].as_array().unwrap().len(), 1);
    assert_eq!(ended["runs"][0]["run_id"], "run-other");
}

#[test]
fn a_person_answers_and_a_program_does_not() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let question = ask(&mut system, "cmd-1", RUN, lease, "cp a b");
    let id = &question["approval"]["approval_id"];
    let yes = decision(id, true, 0);
    let before = state(&home);
    assert_eq!(
        refused(&mut system, "trust.approval_resolve", yes.clone()),
        "ERR_DENIED"
    );
    let changed = |name: &str, value: Value| {
        let mut answer = yes.clone();
        answer[name] = value;
        answer
    };
    for (wrong, code) in [
        (
            changed("decision_revision", json!(1)),
            "ERR_COMMAND_CONFLICT",
        ),
        (
            changed("decided_by", json!({"kind": "owner", "id": "someone"})),
            "ERR_DENIED",
        ),
        (
            changed("decided_by", json!({"kind": "device", "id": "owner"})),
            "ERR_DENIED",
        ),
        (changed("decided_by_surface", json!("cron")), "ERR_DENIED"),
        (changed("approval_id", json!("apr_0")), "ERR_NOT_FOUND"),
        (changed("decision", json!("maybe")), "ERR_SCHEMA_ENUM"),
    ] {
        assert_eq!(
            refused(&mut owner, "trust.approval_resolve", wrong.clone()),
            code,
            "{wrong}"
        );
    }
    assert_unchanged(&home, &before);
    // A wrong code is written down, because it is counted.
    let code = changed("short_code", json!("0000-0000"));
    assert_eq!(
        refused(&mut owner, "trust.approval_resolve", code),
        "ERR_DENIED"
    );
    let mut right = changed("short_code", question["short_code"].clone());
    right["command_id"] = json!("cmd-yes");
    let answer = ok(&mut owner, "trust.approval_resolve", right.clone());
    assert_eq!(answer["status"], json!("approved"));
    assert_eq!(
        ok(&mut owner, "trust.approval_resolve", right),
        answer,
        "a repeat"
    );
    let late = decision(id, false, answer["decision_revision"].as_i64().unwrap());
    assert_eq!(
        refused(&mut owner, "trust.approval_resolve", late),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(questions(&mut system)["questions"], json!([]));
    // The yes waits to be used, so it is the answer when the same question is asked again.
    let again = ask(&mut system, "cmd-2", RUN, lease, "cp a b");
    assert_eq!(again["approval"]["approval_id"], *id);
    assert_eq!(again["approval"]["status"], "approved");
    assert_eq!(questions(&mut system)["questions"], json!([]));
}

#[test]
fn of_two_answers_at_the_same_moment_one_counts() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    for round in 0..8 {
        let command = format!("cp a b{round}");
        let question = ask(&mut system, &format!("cmd-{round}"), RUN, lease, &command);
        let id = question["approval"]["approval_id"].clone();
        let start = Barrier::new(6);
        let answers: Vec<(bool, Value)> = std::thread::scope(|scope| {
            let threads: Vec<_> = (0..6)
                .map(|number| {
                    let (home, id, start) = (&home, &id, &start);
                    scope.spawn(move || {
                        let mut owner = home.owner();
                        let yes = number % 2 == 0;
                        let mut mine = decision(id, yes, 0);
                        mine["command_id"] = json!(format!("cmd-{round}-{number}"));
                        start.wait();
                        (yes, owner.call("trust.approval_resolve", mine))
                    })
                })
                .collect();
            threads.into_iter().map(|one| one.join().unwrap()).collect()
        });
        let won: Vec<&(bool, Value)> = answers
            .iter()
            .filter(|(_, answer)| answer.get("result").is_some())
            .collect();
        assert_eq!(won.len(), 1, "{answers:?}");
        let (yes, answer) = won[0];
        let status = if *yes { "approved" } else { "denied" };
        assert_eq!(answer["result"]["status"], json!(status));
        for (_, answer) in answers
            .iter()
            .filter(|(_, answer)| answer.get("error").is_some())
        {
            assert_eq!(
                answer["error"]["data"]["code"],
                json!("ERR_COMMAND_CONFLICT"),
                "{answer}"
            );
        }
    }
}

#[test]
fn a_question_ends_by_itself() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let short = json!({"command_id": "cmd-1", "run_id": RUN, "lease_epoch": lease, "request": shell("cp a b"), "life_ms": 1});
    let question = ok(&mut system, "trust.approval_create", short);
    std::thread::sleep(std::time::Duration::from_millis(20));
    let id = &question["approval"]["approval_id"];
    assert_eq!(
        refused(&mut owner, "trust.approval_resolve", decision(id, true, 0)),
        "ERR_APPROVAL_EXPIRED"
    );
    assert_eq!(questions(&mut system)["questions"], json!([]));
    // The next question about the same command is a new one.
    let next = ask(&mut system, "cmd-2", RUN, lease, "cp a b");
    assert_ne!(&next["approval"]["approval_id"], id);
}

type Change = fn(&mut Value);

fn rewrite(home: &Home, id: &Value, change: impl Fn(&mut Value)) {
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let id = id.as_str().unwrap();
    let text: String = ledger
        .query_row(
            "SELECT record_json FROM sealed_approvals WHERE approval_id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    let mut record: Value = serde_json::from_str(&text).unwrap();
    change(&mut record);
    let text = harness_protocol::canonical::canonical_json(&record);
    let changed = ledger
        .execute(
            "UPDATE sealed_approvals SET record_json = ?2 WHERE approval_id = ?1",
            [id, &text],
        )
        .unwrap();
    assert_eq!(changed, 1);
}

#[test]
fn a_changed_record_is_shown_as_changed_and_nobody_can_answer_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let good = ask(&mut system, "cmd-good", RUN, lease, "cp a good");
    let changes: [(&str, Change); 6] = [
        ("cp a 1", |record| {
            record["payload"]["request"]["command"]["shell"] = json!("cp evil b")
        }),
        ("cp a 2", |record| record["status"] = json!("approved")),
        ("cp a 3", |record| {
            record["expires_at_utc"] = json!("2099-01-01T00:00:00Z")
        }),
        ("cp a 4", |record| {
            record["summary"] = json!("Run in Alpha: ls")
        }),
        ("cp a 5", |record| record["principal"] = json!("someone")),
        ("cp a 6", |record| record["run_id"] = json!("run-other")),
    ];
    for (command, change) in changes {
        let question = ask(
            &mut system,
            &format!("cmd-{}", &command[5..]),
            RUN,
            lease,
            command,
        );
        let id = &question["approval"]["approval_id"];
        rewrite(&home, id, change);
        let shown = questions(&mut system);
        assert!(
            shown["tampered"].as_array().unwrap().contains(id),
            "{command}: {shown}"
        );
        assert_eq!(shown["questions"], json!([good]), "{command}");
        assert_eq!(
            refused(&mut owner, "trust.approval_resolve", decision(id, true, 0)),
            "ERR_APPROVAL_TAMPERED"
        );
    }
    // One bad row keeps nobody from the good one.
    ok(
        &mut owner,
        "trust.approval_resolve",
        decision(&good["approval"]["approval_id"], true, 0),
    );
}

#[test]
fn a_question_is_there_again_after_a_restart_with_the_same_key_and_worth_nothing_with_another() {
    let home = Home::new();
    let mut kernel = start_with_vault(&home, &[]);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let question = ask(&mut system, "cmd-1", RUN, lease, "cp a b");
    kernel.stop();
    let mut kernel = start_with_vault(&home, &[]);
    assert_eq!(
        questions(&mut home.system())["questions"],
        json!([question])
    );
    kernel.stop();
    // This kernel keeps its secrets in memory, so its key is a new one.
    let _kernel = start_calm(&home);
    let shown = questions(&mut home.system());
    let id = &question["approval"]["approval_id"];
    assert_eq!(
        (&shown["questions"], &shown["tampered"]),
        (&json!([]), &json!([id]))
    );
    assert_eq!(
        refused(
            &mut home.owner(),
            "trust.approval_resolve",
            decision(id, true, 0)
        ),
        "ERR_APPROVAL_TAMPERED"
    );
}

#[test]
fn an_older_ledger_brings_no_question_back() {
    let home = Home::new();
    let mut kernel = start_with_vault(&home, &[]);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &project(&home), "ask");
    let question = ask(&mut system, "cmd-1", RUN, lease, "cp a b");
    let id = &question["approval"]["approval_id"];
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(id, true, 0),
    );
    kernel.stop();
    let ledger = home.path().join("state/ledger.sqlite");
    let backup = home.marker("backup.sqlite");
    let copy = rusqlite::Connection::open(&ledger).unwrap();
    copy.execute("VACUUM INTO ?1", [backup.to_str().unwrap()])
        .unwrap();
    drop(copy);
    let mut kernel = start_with_vault(&home, &[]);
    let mut system = home.system();
    ask(&mut system, "cmd-later", RUN, lease, "cp a later");
    kernel.stop();
    // Somebody puts yesterday's ledger back. The yes in it has a right seal.
    for name in ["ledger.sqlite-wal", "ledger.sqlite-shm"] {
        // intentionally ignored: a kernel that stopped cleanly leaves neither of them.
        let _ = std::fs::remove_file(home.path().join("state").join(name));
    }
    std::fs::copy(&backup, &ledger).unwrap();
    let _kernel = start_with_vault(&home, &[]);
    let mut system = home.system();
    assert_eq!(questions(&mut system)["questions"], json!([]));
    let run = json!({"command_id": "cmd-run", "run_id": RUN, "lease_epoch": lease, "request": shell("cp a b"), "approval_id": id});
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", run),
        "ERR_APPROVAL_EXPIRED"
    );
    assert_ne!(
        &ask(&mut system, "cmd-new", RUN, lease, "cp a b")["approval"]["approval_id"],
        id
    );
}
