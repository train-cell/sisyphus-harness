//! What a program of a part gets at the edges (plan §12, §6.2, decision D51): never more than the run, the rules of the owner and its own
//! manifest give together, never longer than its run or its kernel, and no answer that breaks the connection of whoever asked. The kernel, the
//! sandbox, Node and the programs are the real ones.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::Lab;
use common::machine::{ok, refused};
use common::parts::{
    LONG, METHOD, PART, READS, RUNS, Run, files, in_use, lab, places, staged, trying, until,
};
use common::work::until_lost;
use harness_protocol::reader::parse_strict;
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::symlink;
use std::process::Command;
use std::time::Instant;

fn is_no(said: &Value) -> bool {
    said.as_str().is_some_and(|text| text.starts_with("NO "))
}

/// Nobody asks a person while a part works. So what a rule asks about is closed for it.
#[test]
fn what_the_owner_wants_to_be_asked_about_is_closed_for_a_part() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS, READS]));
    let rule = "version = 1\npolicy_version = \"1.0.0\"\n\n[[path]]\nid = \"my-notes\"\ndecision = \"ask\"\naccess = [\"read\"]\nglobs = [\"notes.md\"]\nreason = \"I want to know who reads them.\"\nmatch = [\"notes.md\"]\nnot_match = [\"άλλη.md\"]\n";
    lab.home.config("rules.toml", rule);
    let run = Run::new(&mut lab, "run-1");
    fs::write(run.root.join("άλλη.md"), "άλλη").unwrap();
    let wish = json!({"permission": "fs_read", "tool_class": "read", "paths": ["notes.md"]});
    let ask = json!({"run_id": "run-1", "request": wish});
    let told = ok(&mut lab.system, "trust.check_permission", ask);
    assert_eq!(told["verdict"], "ask", "{told}");
    let system = &mut lab.system;
    let open = json!({"path": run.root.join("άλλη.md")});
    assert_eq!(run.answer(system, &sha256, "read", open), json!("άλλη"));
    let asked = json!({"path": run.root.join("notes.md")});
    let text = run.answer(system, &sha256, "read", asked);
    assert!(is_no(&text), "{text}");
}

/// Node opens what a link in the project names. The sandbox looks at the real place.
#[test]
fn a_link_in_the_project_leads_a_part_nowhere() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS, READS]));
    let run = Run::new(&mut lab, "run-1");
    let outside = lab.home.marker("ξένα");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("λόγια.txt"), "ξένο").unwrap();
    fs::write(run.root.join(".env"), "KEY=μυστικό").unwrap();
    let state = lab.home.path().join("state");
    for (name, to, below) in [
        ("a", &outside, "λόγια.txt"),
        ("b", &state, "ledger.sqlite"),
        ("c.md", &run.root.join(".env"), ""),
    ] {
        let link = run.root.join(name);
        symlink(to, &link).unwrap();
        let file = if below.is_empty() {
            link
        } else {
            link.join(below)
        };
        assert!(file.exists(), "{name}");
        let said = run.answer(&mut lab.system, &sha256, "read", json!({"path": file}));
        assert!(is_no(&said), "{name}: {said}");
    }
}

/// Every client ends its connection at a line that is not strict JSON, and with it all other work on it.
#[test]
fn an_answer_that_no_client_reads_is_none() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    for (levels, is_answer) in [(1, true), (62, true), (63, false), (100, false)] {
        let ask = run.ask(&sha256, "deep", json!({"levels": levels}));
        let line = json!({"jsonrpc": "2.0", "id": "deep", "method": METHOD, "params": ask});
        lab.system.send_raw(&line.to_string());
        let line = lab.system.read_raw().unwrap();
        let read = parse_strict(&line, line.len());
        let read = read.unwrap_or_else(|error| panic!("{levels}: {error:?}"));
        let refusal = &read["result"]["refusal"];
        assert_eq!(refusal.is_null(), is_answer, "{levels}: {refusal}");
        if !is_answer {
            assert_eq!(refusal["code"], "ERR_NO_ANSWER");
        }
    }
}

/// The programs of this kernel that work in the folder of a part.
fn at_work(place: &str) -> usize {
    let all = Command::new("/bin/ps").args(["-axo", "command="]).output();
    let all = String::from_utf8_lossy(&all.unwrap().stdout).into_owned();
    all.lines().filter(|line| line.contains(place)).count()
}

/// The folder in which the only part of this home works now.
fn place_of(lab: &Lab) -> String {
    let home = lab.home.path().canonicalize().unwrap();
    let digest = common::evolving::sha256(home.to_str().unwrap().as_bytes());
    let prefix = format!("hk-{}-", &digest[..6]);
    let all = fs::read_dir(std::env::temp_dir()).unwrap();
    let mut names = all.map(|one| one.unwrap().file_name().to_string_lossy().into_owned());
    names.find(|name| name.starts_with(&prefix)).unwrap()
}

#[test]
fn a_run_that_is_cancelled_takes_its_part_with_it() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask.clone()});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let place = place_of(&lab);
    until(|| at_work(&place) > 0);
    let begun = Instant::now();
    let cancel = json!({"command_id": "cancel-1", "run_id": "run-1", "reason": "φτάνει"});
    ok(&mut lab.owner, "run.cancel", cancel);
    let told = asking.next_answer();
    assert_eq!(told["result"]["answer"], Value::Null, "{told}");
    assert!(begun.elapsed() < LONG / 2);
    assert_eq!((at_work(&place), places(&lab)), (0, 0));
    let told = lab.system.call(METHOD, ask);
    assert!(told["error"].is_object(), "{told}");
}

/// The next worker gets its token when nothing of the last one works any more. The conversation goes on with the version that it has.
#[test]
fn a_run_that_changes_hands_takes_its_part_with_it_and_the_next_worker_can_ask() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let mut run = Run::new(&mut lab, "run-1");
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask.clone()});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let place = place_of(&lab);
    until(|| at_work(&place) > 0);
    let begun = Instant::now();
    let take = json!({"command_id": "take-1", "run_id": "run-1"});
    let taken = until_lost(|| lab.system.call("run.take_over", take.clone()));
    assert_eq!((at_work(&place), places(&lab)), (0, 0));
    assert!(begun.elapsed() < LONG / 2);
    let told = asking.next_answer();
    assert_eq!(told["result"]["answer"], Value::Null, "{told}");
    assert_eq!(refused(&mut lab.system, METHOD, ask), "ERR_STALE_LEASE");
    run.lease = taken["result"]["run"]["lease_epoch"].as_i64().unwrap();
    let said = run.answer(&mut lab.system, &sha256, "which", json!({}));
    assert_eq!(said, json!("ένα"));
}

#[test]
fn a_kernel_that_is_killed_leaves_no_program_of_a_part_and_the_next_one_takes_its_folder_away() {
    let mut lab = lab();
    let sha256 = in_use(&mut lab, "grow-1", &files("ένα", &[RUNS]));
    let run = Run::new(&mut lab, "run-1");
    let mut asking = lab.home.system();
    let mut ask = run.ask(&sha256, "wait", json!({}));
    ask["wall_ms"] = json!(120_000);
    let line = json!({"jsonrpc": "2.0", "id": "waits", "method": METHOD, "params": ask});
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    let place = place_of(&lab);
    until(|| at_work(&place) > 0);
    // Exactly the kernel that this test has started.
    lab.kernel.child.kill().unwrap();
    lab.kernel.child.wait().unwrap();
    until(|| at_work(&place) == 0);
    lab.again(&[]);
    until(|| places(&lab) == 0);
    let said = run.answer(&mut lab.system, &sha256, "which", json!({}));
    assert_eq!(said, json!("ένα"));
}

/// The kit refuses such a right, because the sandbox gives the whole project or nothing. Work that tries a version comes here without the kit.
#[test]
fn a_right_to_read_one_folder_is_refused_and_not_given_in_part() {
    let mut lab = lab();
    let run = trying(&mut lab, "growth_trial", "shell");
    fs::create_dir_all(run.root.join("docs")).unwrap();
    for (name, scopes) in [
        ("fs_read", r#"["docs"]"#),
        ("fs_read", r#"[".", "docs"]"#),
        ("fs_write", r#"["docs"]"#),
    ] {
        let right = format!(r#"{{"permission": "{name}", "scopes": {scopes}}}"#);
        let sha256 = staged(&mut lab, PART, "ring_2b", &files("ένα", &[RUNS, &right]));
        let ask = run.ask(&sha256, "which", json!({}));
        let code = refused(&mut lab.system, METHOD, ask);
        assert_eq!(code, "ERR_DENIED", "{name} {scopes}");
    }
}
