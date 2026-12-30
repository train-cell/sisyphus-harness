//! A tool that the harness has grown answers in a run (plan §12, §10.7, decision D51): `trust.run_part`. The kernel, the sandbox, Node and
//! the programs of the parts are the real ones. The test writes what the gate has said about a change (`common::evolving`) and, for the programs
//! that try to break out, the receipt of the kit. The template of a tool pack goes through the real kit.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::code_of;
use common::machine::{ok, project, refused, submitted_in};
use common::parts::{
    LONG, METHOD, PART, READS, RUNS, Run, WRITES, at_work, begun_in, comes_into_canary, files,
    in_use, lab, places, staged, trying, until,
};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[test]
fn a_tool_that_the_harness_has_grown_answers_in_a_run() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let system = &mut lab.system;
    let args = json!({"text": "Γεια σου, κόσμε των εργαλείων"});
    assert_eq!(run.answer(system, &sha256, "count", args), json!(5));
    // What it prints beside its answer is no answer, and a program that leaves something open ends all the same.
    let args = json!({"text": "η σωστή"});
    assert_eq!(run.answer(system, &sha256, "say", args), json!("η σωστή"));
    let left = run.answer(system, &sha256, "leave", json!({}));
    assert_eq!(left, json!("έμεινε κάτι"));
    let nothing = run.answer(system, &sha256, "nothing", json!({}));
    assert_eq!(nothing, Value::Null);
    // It says no with its own code, and every end without an answer has one.
    for (tool, end, code) in [
        ("other", "exited", "ERR_TOOL"),
        ("crash", "exited", "ERR_NO_ANSWER"),
        ("long", "output_limit", "ERR_NO_ANSWER"),
    ] {
        let said = run.refusal(system, &sha256, tool);
        assert_eq!(said, (end.to_owned(), code.to_owned()), "{tool}");
    }
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(500);
    let told = ok(system, METHOD, ask);
    assert_eq!(told["end"], "deadline");
    assert_eq!(told["refusal"]["code"], "ERR_NO_END");
    assert_eq!(places(&lab), 0);
}

#[test]
fn the_template_goes_through_the_kit_and_answers_in_its_canary() {
    let mut lab = lab();
    // The whole folder, as somebody would copy it: a file that the kit wants later is in it too.
    let folder =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../templates/organs/toolpack_template");
    let listed = fs::read_dir(&folder).unwrap();
    let names: Vec<String> = listed
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| !name.starts_with('.'))
        .collect();
    let read = |name: &String| fs::read_to_string(folder.join(name)).unwrap();
    let files: Vec<(&str, String)> = names.iter().map(|name| (&**name, read(name))).collect();
    let mut wish = lab.wish_as("grow-1", PART, "mcp_policy", "ring_2b", "grow-1");
    let sha256 = staged(&mut lab, PART, "ring_2b", &files);
    wish["sha256"] = json!(sha256);
    ok(&mut lab.system, "promotion.propose", wish);
    let ask = json!({"candidate_id": "grow-1"});
    let receipt = ok(&mut lab.system, "promotion.check_part", ask);
    assert_eq!(receipt["passed"], true, "{receipt}");
    comes_into_canary(&mut lab, "grow-1");
    let root = project(&lab.home);
    let mut answers = 0;
    for number in 0..20 {
        // Half of the conversations have it, and the others know nothing of it.
        let id = format!("run-{number}");
        let has = {
            let made = submitted_in(&mut lab.system, &id, &root, "ask");
            let lease = made["run"]["lease_epoch"].as_i64().unwrap();
            let run = Run {
                id: id.clone(),
                root: root.clone(),
                lease,
            };
            let has = lab.arms(&id)["grow-1"] == "new";
            let ask = run.ask(&sha256, "count_words", json!({"text": "Γεια σου κόσμε"}));
            if has {
                let told = ok(&mut lab.system, METHOD, ask);
                assert_eq!(told["answer"], json!({"result": 3}), "{told}");
            } else {
                assert_eq!(refused(&mut lab.system, METHOD, ask), "ERR_STALE_BASE");
            }
            has
        };
        answers += u32::from(has);
    }
    assert!((1..20).contains(&answers), "{answers} of 20");
}

#[test]
fn it_reaches_nothing_that_its_manifest_does_not_name() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let (notes, home) = (run.root.join("notes.md"), lab.home.path());
    let system = &mut lab.system;
    let mut no = |tool: &str, args: Value| {
        let said = run.answer(system, &sha256, tool, args);
        assert!(
            said.as_str().is_some_and(|text| text.starts_with("NO ")),
            "{tool}: {said}"
        );
    };
    no("read", json!({"path": notes}));
    no("read", json!({"path": home.join("state/ledger.sqlite")}));
    no("read", json!({"path": "/etc/hosts"}));
    no("write", json!({"path": notes}));
    no("write", json!({"path": "mine.txt"}));
    no("write", json!({"path": "/tmp/part-was-here.txt"}));
    no("net", json!({"port": port}));
    no("start", json!({}));
    assert!(listener.accept().is_err(), "somebody has connected");
    let at = run.answer(system, &sha256, "where", json!({}));
    assert_eq!(at["project"], Value::Null);
    let names = run.answer(system, &sha256, "env", json!({}));
    let is_known = |name: &Value| !name.as_str().unwrap().starts_with("HARNESS");
    assert!(names.as_array().unwrap().iter().all(is_known), "{names}");
    assert_eq!(fs::read_to_string(&notes).unwrap(), "πρώτη γραμμή\n");
}

#[test]
fn with_the_right_to_read_it_sees_the_project_and_no_secret_of_it() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS, READS, WRITES]));
    let run = Run::new(&mut lab, "run-1");
    let (notes, key) = (run.root.join("notes.md"), run.root.join(".env"));
    fs::write(&key, "KEY=μυστικό").unwrap();
    let system = &mut lab.system;
    let at = run.answer(system, &sha256, "where", json!({}));
    assert_eq!(at["project"], json!(run.root));
    let text = run.answer(system, &sha256, "read", json!({"path": notes}));
    assert_eq!(text, json!("πρώτη γραμμή\n"));
    let text = run.answer(system, &sha256, "read", json!({"path": key}));
    assert!(text.as_str().unwrap().starts_with("NO "), "{text}");
    // Git has to find its settings, so they are open, and the words in them that give a right are taken out like a stored secret.
    let settings = run.root.join(".git/config");
    fs::create_dir_all(run.root.join(".git")).unwrap();
    let address = format!("https://{}@example.com/a.git", "me:tok-of-a-remote-4821");
    fs::write(&settings, format!("[remote \"a\"]\n\turl = {address}\n")).unwrap();
    let text = run.answer(system, &sha256, "read", json!({"path": settings}));
    let text = text.as_str().unwrap();
    assert!(
        text.starts_with("[remote") && !text.contains("tok-"),
        "{text}"
    );
    // To write means its own folder, which goes with the answer.
    let own = run.answer(system, &sha256, "write", json!({"path": "mine.txt"}));
    assert_eq!(own, json!("written"));
    let other = run.answer(system, &sha256, "write", json!({"path": notes}));
    assert!(other.as_str().unwrap().starts_with("NO "), "{other}");
    let again = run.answer(system, &sha256, "read", json!({"path": "mine.txt"}));
    assert!(again.as_str().unwrap().starts_with("NO "), "{again}");
    // The owner has closed the project for every run.
    let rule = "version = 1\npolicy_version = \"1.0.0\"\n\n[[path]]\nid = \"my-notes\"\ndecision = \"deny\"\nglobs = [\"notes.md\"]\nreason = \"Nobody reads them.\"\nmatch = [\"notes.md\"]\nnot_match = [\"other.md\"]\n";
    let rules = lab.home.path().join("config/rules.toml");
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let begun = Instant::now();
    let written = rules.with_extension("new");
    fs::write(&written, rule).unwrap();
    common::owner_only(&written);
    fs::rename(&written, &rules).unwrap();
    // What worked with the rules of before ends at once, and the next question finds the note closed.
    let told = asking.next_answer();
    assert_eq!(code_of(&told), "ERR_PART_WITHDRAWN", "{told}");
    assert!(begun.elapsed() < LONG / 2);
    let system = &mut lab.system;
    let text = run.answer(system, &sha256, "read", json!({"path": notes}));
    assert!(text.as_str().unwrap().starts_with("NO "), "{text}");
}

/// Git cannot work without its settings, and people keep tokens there. What a part has read of them goes to a model, as what a command prints.
#[test]
fn a_token_in_the_settings_of_git_never_leaves_a_part() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS, READS]));
    let run = Run::new(&mut lab, "run-1");
    let settings = run.root.join(".git/config");
    fs::create_dir_all(settings.parent().unwrap()).unwrap();
    let address = |who: &str| format!("https://{who}@example.com/a.git");
    let url = address("someone:tok-remote-4821");
    fs::write(
        &settings,
        format!("[remote \"origin\"]\n\turl = {url}\n[branch \"κλάδος\"]\n"),
    )
    .unwrap();
    let ask = json!({"path": settings});
    let said = run.answer(&mut lab.system, &sha256, "read", ask);
    let said = said.as_str().unwrap();
    assert!(!said.contains("tok-remote"), "{said}");
    // A refusal is a text of the part too.
    let ask = run.ask(&sha256, "refuse", json!({"path": settings}));
    let told = ok(&mut lab.system, METHOD, ask);
    assert_eq!(told["refusal"]["code"], "ERR_SAID", "{told}");
    assert!(!told.to_string().contains("tok-remote"), "{told}");
}

#[test]
fn a_conversation_keeps_its_version_until_that_one_is_taken_back() {
    let mut lab = lab();
    let one = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let old = Run::new(&mut lab, "run-old");
    let two = in_use(&mut lab, "grow-2", &files("δύο", &[RUNS]));
    let new = Run::new(&mut lab, "run-new");
    let system = &mut lab.system;
    assert_eq!(old.answer(system, &one, "which", json!({})), json!("ένα"));
    assert_eq!(new.answer(system, &two, "which", json!({})), json!("δύο"));
    // Nobody gets the version of another conversation.
    for (run, other) in [(&old, &two), (&new, &one)] {
        let ask = run.ask(other, "which", json!({}));
        assert_eq!(refused(system, METHOD, ask), "ERR_STALE_BASE");
    }
    // In the middle of its work, and faster than it would have ended.
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    let mut ask = new.ask(&two, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let ask = json!({"candidate_id": "grow-2", "reason": "δεν μετρά σωστά"});
    let begun = Instant::now();
    ok(&mut lab.owner, "promotion.roll_back", ask);
    let told = asking.next_answer();
    assert_eq!(code_of(&told), "ERR_PART_WITHDRAWN", "{told}");
    assert!(begun.elapsed() < LONG / 2);
    until(|| places(&lab) == 0);
    let system = &mut lab.system;
    let ask = new.ask(&two, "which", json!({}));
    assert_eq!(refused(system, METHOD, ask), "ERR_STALE_BASE");
    assert_eq!(new.answer(system, &one, "which", json!({})), json!("ένα"));
}

#[test]
fn a_part_that_the_owner_turns_off_ends_at_once_and_comes_back_whole() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let off = json!({"artifact_id": PART});
    let begun = Instant::now();
    ok(&mut lab.owner, "store.disable_organ", off.clone());
    let told = asking.next_answer();
    assert_eq!(code_of(&told), "ERR_PART_WITHDRAWN", "{told}");
    assert!(begun.elapsed() < LONG / 2);
    let ask = run.ask(&sha256, "which", json!({}));
    let code = refused(&mut lab.system, METHOD, ask);
    assert_eq!(code, "ERR_PART_WITHDRAWN");
    ok(&mut lab.owner, "store.enable_organ", off);
    let said = run.answer(&mut lab.system, &sha256, "which", json!({}));
    assert_eq!(said, json!("ένα"));
}

/// The kernel looks at the state of a part, at its version, at its manifest and at each file, one after the other. Whatever is gone by the next
/// look is gone for one reason, and a model that reads another one tries again.
#[test]
fn a_part_that_is_put_away_between_two_looks_is_said_to_be_put_away() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let mut asking: Vec<_> = (0..4).map(|_| lab.home.system()).collect();
    let part = json!({"artifact_id": PART});
    for round in 0..40_u64 {
        for one in &mut asking {
            one.wait_up_to(LONG);
            let ask = run.ask(&sha256, "which", json!({}));
            let line =
                json!({"jsonrpc": "2.0", "id": round.to_string(), "method": METHOD, "params": ask});
            one.send_raw(&line.to_string());
        }
        // Each round at another moment of the call.
        std::thread::sleep(Duration::from_micros(500 * round));
        ok(&mut lab.owner, "store.disable_organ", part.clone());
        for one in &mut asking {
            let told = one.next_answer();
            let has_answered = told["result"]["answer"] == "ένα";
            assert!(
                has_answered || code_of(&told) == "ERR_PART_WITHDRAWN",
                "round {round}: {told}"
            );
        }
        ok(&mut lab.owner, "store.enable_organ", part.clone());
    }
}

#[test]
fn whoever_goes_away_or_stops_the_run_ends_the_program_too() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask});
    let mut gone = lab.home.system();
    gone.send_raw(&line.to_string());
    let place = begun_in(&lab);
    drop(gone);
    until(|| places(&lab) == 0);
    assert_eq!(at_work(&place), 0);
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    asking.send_raw(&line.to_string());
    let place = begun_in(&lab);
    ok(
        &mut lab.owner,
        "trust.kill_sandbox",
        json!({"run_id": "run-1"}),
    );
    let told = asking.next_answer();
    assert_eq!(told["result"]["end"], "stopped", "{told}");
    assert_eq!(told["result"]["refusal"]["code"], "ERR_NO_ANSWER");
    assert_eq!((at_work(&place), places(&lab)), (0, 0));
}

#[test]
fn nobody_runs_what_nobody_has_accepted_except_work_that_tries_it() {
    let mut lab = lab();
    let sha256 = staged(&mut lab, PART, "ring_2b", &files("ένα", &[RUNS]));
    for origin in ["test", "growth_trial", "evolve_trial", "eval_run"] {
        let tries = trying(&mut lab, origin, "shell");
        let said = tries.answer(&mut lab.system, &sha256, "which", json!({}));
        assert_eq!(said, json!("ένα"), "{origin}");
    }
    let run = Run::new(&mut lab, "run-1");
    let ask = run.ask(&sha256, "which", json!({}));
    let code = refused(&mut lab.system, METHOD, ask.clone());
    assert_eq!(code, "ERR_STALE_BASE");
    // A run of the calendar works for a person and is no trial.
    let calendar = trying(&mut lab, "cron_run", "shell");
    let of_calendar = calendar.ask(&sha256, "which", json!({}));
    let code = refused(&mut lab.system, METHOD, of_calendar);
    assert_eq!(code, "ERR_STALE_BASE");
    // It is a question of a run, and not of a person.
    let code = refused(&mut lab.owner, METHOD, ask);
    assert_eq!(code, "ERR_DENIED");
}

#[test]
fn a_part_without_a_right_or_a_program_is_refused_before_anything_starts() {
    let mut lab = lab();
    let run = trying(&mut lab, "test", "shell");
    let mut one = |ring: &str, files: &[(&str, String)]| {
        let sha256 = staged(&mut lab, PART, ring, files);
        let code = refused(
            &mut lab.system,
            METHOD,
            run.ask(&sha256, "which", json!({})),
        );
        assert_eq!(places(&lab), 0);
        code
    };
    let whole = files("ένα", &[RUNS]);
    assert_eq!(one("ring_2b", &files("ένα", &[])), "ERR_DENIED");
    let other = r#"{"permission": "process_exec", "scopes": ["other.mjs"]}"#;
    assert_eq!(one("ring_2b", &files("ένα", &[other])), "ERR_DENIED");
    assert_eq!(one("ring_2b", &whole[..1]), "ERR_CONTRACT_RULE");
    assert_eq!(one("ring_2b", &whole[1..]), "ERR_CONTRACT_RULE");
    assert_eq!(one("ring_1", &whole), "ERR_CONTRACT_RULE");
    let broken = [whole[0].clone(), ("organ.json", "{".to_owned())];
    assert_eq!(one("ring_2b", &broken), "ERR_CONTRACT_RULE");
    for (wall_ms, code) in [(0, "ERR_SCHEMA_RANGE"), (120_001, "ERR_SCHEMA_RANGE")] {
        let mut ask = run.ask(&"a".repeat(64), "which", json!({}));
        ask["wall_ms"] = json!(wall_ms);
        assert_eq!(refused(&mut lab.system, METHOD, ask), code);
    }
    // A run without programs starts none, and nobody asks with an old lease.
    let sha256 = staged(&mut lab, PART, "ring_2b", &whole);
    let reader = trying(&mut lab, "test", "read");
    let of_reader = reader.ask(&sha256, "which", json!({}));
    assert_eq!(refused(&mut lab.system, METHOD, of_reader), "ERR_DENIED");
    let mut stale = trying(&mut lab, "replay", "shell").ask(&sha256, "which", json!({}));
    stale["lease_epoch"] = json!(7);
    assert_eq!(refused(&mut lab.system, METHOD, stale), "ERR_STALE_LEASE");
}
