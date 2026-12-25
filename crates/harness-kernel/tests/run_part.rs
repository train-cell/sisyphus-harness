//! A tool that the harness has grown answers in a run (plan §12, §10.7, decision D51): `trust.run_part`. The kernel, the sandbox, Node and
//! the programs of the parts are the real ones. The test writes what the gate has said about a change (`common::evolving`) and, for the programs
//! that try to break out, the receipt of the kit. The template of a tool pack goes through the real kit.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Client;
use common::candidates::written;
use common::evolving::{Lab, Task, code_of, sha256};
use common::installed::lab_with_kit;
use common::machine::{contract, ok, project, refused, submit, submitted_in};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const METHOD: &str = "trust.run_part";
const PART: &str = "tool.words";
const LONG: Duration = Duration::from_secs(120);
const RUNS: &str = r#"{"permission": "process_exec", "scopes": ["entry.mjs"]}"#;
const READS: &str = r#"{"permission": "fs_read", "scopes": ["."]}"#;
const WRITES: &str = r#"{"permission": "fs_write", "scopes": ["."]}"#;
/// A tool pack with a tool for each thing that a test wants to see.
const TOOLS: &str = r#"
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const refuse = (code) => Object.assign(new Error(`δεν γίνεται: ${code}`), { code });
const seen = async (act) => { try { return await act(); } catch (error) { return `NO ${error.code ?? error.cause?.code ?? error.message}`; } };
const TOOLS = {
  count: ({ text }) => text.split(/\s+/u).filter(Boolean).length,
  which: () => "VERSION",
  say: ({ text }) => { console.log(`{"ok":true,"answer":"λάθος"}`); console.error("θόρυβος"); return text; },
  nothing: () => undefined,
  crash: () => process.exit(3),
  long: () => "x".repeat(2 << 20),
  wait: async () => { setInterval(() => {}, 1000); await sleep(60_000); return "τέλος"; },
  leave: () => { setInterval(() => {}, 1000); return "έμεινε κάτι"; },
  read: ({ path }) => seen(() => readFileSync(path, "utf8")),
  write: ({ path }) => seen(() => { writeFileSync(path, "x"); return existsSync(path) ? "written" : "nothing"; }),
  net: ({ port }) => seen(async () => (await fetch(`http://127.0.0.1:${port}/`)).status),
  start: () => seen(async () => (await import("node:child_process")).execFileSync("/usr/bin/id").toString()),
  env: () => Object.keys(process.env).sort(),
  where: ({}, project) => ({ project, here: process.cwd() }),
};
export async function run({ tool, args }, { project }) {
  if (!Object.hasOwn(TOOLS, tool)) throw refuse("ERR_TOOL");
  return TOOLS[tool](args, project);
}
"#;

/// Everything in it that is on the way of a part, with automatic promotion on.
fn lab() -> Lab {
    let mut lab = lab_with_kit();
    let on = json!({"enabled": true});
    ok(&mut lab.owner, "guards.set_autopromote", on);
    lab
}

fn manifest(rights: &[&str]) -> String {
    format!(
        r#"{{"organ_id": "{PART}", "kind": "toolpack", "ring": "ring_2b", "permissions": [{}]}}"#,
        rights.join(", ")
    )
}

/// The files of a version that calls itself so.
fn files(version: &str, rights: &[&str]) -> Vec<(&'static str, String)> {
    vec![
        ("entry.mjs", TOOLS.replace("VERSION", version)),
        ("organ.json", manifest(rights)),
    ]
}

/// Lays a version into the store. Nobody has accepted it yet.
fn staged(lab: &mut Lab, id: &str, ring: &str, files: &[(&str, String)]) -> String {
    let named: Vec<(&str, &str)> = files.iter().map(|(name, text)| (*name, &**text)).collect();
    let manifest = written(&lab.home, id, "mcp_policy", ring, &named);
    ok(
        &mut lab.system,
        "store.stage_candidate",
        json!({"candidate": id, "manifest": manifest}),
    );
    manifest["sha256"].as_str().unwrap().to_owned()
}

/// A change with these files, with the word of the gate and the yes of the owner.
fn accepted(lab: &mut Lab, change: &str, files: &[(&str, String)]) -> String {
    let mut wish = lab.wish_as(change, PART, "mcp_policy", "ring_2b", change);
    let sha256 = staged(lab, PART, "ring_2b", files);
    wish["sha256"] = json!(sha256);
    ok(&mut lab.system, "promotion.propose", wish);
    let receipt = "a".repeat(64);
    lab.raw(&format!("UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}' WHERE candidate_id = '{change}'"));
    comes_into_canary(lab, change);
    sha256
}

fn comes_into_canary(lab: &mut Lab, change: &str) {
    lab.decide(change, "accept", "owner", 0.0);
    lab.approve(change);
    lab.step("promotion.start_shadow", change);
    let story = lab.step("promotion.start_canary", change);
    assert_eq!(story["status"], "canary", "{story}");
}

/// The same, and in use for everybody.
fn in_use(lab: &mut Lab, change: &str, files: &[(&str, String)]) -> String {
    let sha256 = accepted(lab, change, files);
    lab.sessions(change, 20, |_| Task::Good);
    let story = lab.step("promotion.promote", change);
    assert_eq!(story["status"], "promoted", "{story}");
    sha256
}

/// A run of a person in a real project.
struct Run {
    id: String,
    root: PathBuf,
    lease: i64,
}

impl Run {
    fn new(lab: &mut Lab, id: &str) -> Self {
        let root = project(&lab.home);
        let made = submitted_in(&mut lab.system, id, &root, "ask");
        Self {
            id: id.to_owned(),
            root,
            lease: made["run"]["lease_epoch"].as_i64().unwrap(),
        }
    }

    fn ask(&self, sha256: &str, tool: &str, args: Value) -> Value {
        json!({"run_id": self.id, "lease_epoch": self.lease, "artifact_id": PART, "sha256": sha256,
               "input": {"tool": tool, "args": args}})
    }

    fn answer(&self, system: &mut Client, sha256: &str, tool: &str, args: Value) -> Value {
        let told = ok(system, METHOD, self.ask(sha256, tool, args));
        assert_eq!(told["refusal"], Value::Null, "{told}");
        assert_eq!(told["end"], "exited");
        told["answer"].clone()
    }

    fn refusal(&self, system: &mut Client, sha256: &str, tool: &str) -> (String, String) {
        let told = ok(system, METHOD, self.ask(sha256, tool, json!({})));
        assert_eq!(told["answer"], Value::Null, "{told}");
        let word = |value: &Value| value.as_str().unwrap().to_owned();
        (word(&told["end"]), word(&told["refusal"]["code"]))
    }
}

/// The folders in which parts of this home work.
fn places(lab: &Lab) -> usize {
    let home = lab.home.path().canonicalize().unwrap();
    let prefix = format!("hk-{}-", &sha256(home.to_str().unwrap().as_bytes())[..6]);
    let all = fs::read_dir(std::env::temp_dir()).unwrap();
    all.filter(|entry| {
        let name = entry.as_ref().unwrap().file_name();
        name.to_string_lossy().starts_with(&prefix)
    })
    .count()
}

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
    let template = |name: &str| {
        let folder = "../../templates/organs/toolpack_template";
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(folder);
        fs::read_to_string(path.join(name)).unwrap()
    };
    let names = [
        "README.md",
        "cases.json",
        "entry.mjs",
        "organ.json",
        "text-test.json",
    ];
    let files = names.map(|name| (name, template(name)));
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
            let ask = run.ask(&sha256, "count_words", json!(["Γεια σου κόσμε"]));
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
    until(|| places(&lab) == 1);
    drop(gone);
    until(|| places(&lab) == 0);
    let mut asking = lab.home.system();
    asking.wait_up_to(LONG);
    asking.send_raw(&line.to_string());
    until(|| places(&lab) == 1);
    ok(
        &mut lab.owner,
        "trust.kill_sandbox",
        json!({"run_id": "run-1"}),
    );
    let told = asking.next_answer();
    assert_eq!(told["result"]["end"], "stopped", "{told}");
    assert_eq!(told["result"]["refusal"]["code"], "ERR_NO_ANSWER");
    assert_eq!(places(&lab), 0);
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

/// A run of another origin than a person, with this class of tools.
fn trying(lab: &mut Lab, origin: &str, class: &str) -> Run {
    let id = format!("run-{origin}-{class}");
    let root = project(&lab.home);
    let session = json!({"session_id": format!("sess-{id}"), "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"});
    ok(&mut lab.system, "ledger.session_create", session);
    let caps = json!({"max_tokens": 1000});
    let mut wish = contract(&id, &format!("sess-{id}"), root.to_str().unwrap(), caps);
    wish["tool_classes"] = json!([class]);
    let made = submit(&mut lab.system, wish, json!({"origin_id": origin}));
    let lease = made["run"]["lease_epoch"].as_i64().unwrap();
    Run { id, root, lease }
}

/// Sooner than the longest time of a part, so a program that ends by itself does not count as one that was ended.
fn until(mut is_so: impl FnMut() -> bool) {
    let end = Instant::now() + LONG / 2;
    while !is_so() {
        assert!(Instant::now() < end, "it never happens");
        std::thread::sleep(Duration::from_millis(20));
    }
}
