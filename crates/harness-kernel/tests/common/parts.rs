//! Parts with a program that runs ask (`trust.run_part`): a tool pack with a tool for each thing that a test wants to see, the way of a
//! version into use, and the runs that ask it.

use super::Client;
use super::candidates::written;
use super::evolving::{Lab, Task, sha256};
use super::installed::lab_with_kit;
use super::machine::{contract, ok, project, submit, submitted_in};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

pub const METHOD: &str = "trust.run_part";
pub const PART: &str = "tool.words";
pub const LONG: Duration = Duration::from_secs(120);
pub const RUNS: &str = r#"{"permission": "process_exec", "scopes": ["entry.mjs"]}"#;
pub const READS: &str = r#"{"permission": "fs_read", "scopes": ["."]}"#;
pub const WRITES: &str = r#"{"permission": "fs_write", "scopes": ["."]}"#;
/// A tool pack with a tool for each thing that a test wants to see.
pub const TOOLS: &str = r#"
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
  refuse: ({ path }) => { throw Object.assign(new Error(readFileSync(path, "utf8")), { code: "ERR_SAID" }); },
  write: ({ path }) => seen(() => { writeFileSync(path, "x"); return existsSync(path) ? "written" : "nothing"; }),
  net: ({ port }) => seen(async () => (await fetch(`http://127.0.0.1:${port}/`)).status),
  start: () => seen(async () => (await import("node:child_process")).execFileSync("/usr/bin/id").toString()),
  env: () => Object.keys(process.env).sort(),
  where: ({}, project) => ({ project, here: process.cwd() }),
  deep: ({ levels }) => { let whole = 1; for (let at = 0; at < levels; at += 1) whole = [whole]; return whole; },
};
export async function run({ tool, args }, { project }) {
  if (!Object.hasOwn(TOOLS, tool)) throw refuse("ERR_TOOL");
  return TOOLS[tool](args, project);
}
"#;

/// Everything in it that is on the way of a part, with automatic promotion on.
pub fn lab() -> Lab {
    let mut lab = lab_with_kit();
    let on = json!({"enabled": true});
    ok(&mut lab.owner, "guards.set_autopromote", on);
    lab
}

pub fn manifest(rights: &[&str]) -> String {
    format!(
        r#"{{"organ_id": "{PART}", "kind": "toolpack", "ring": "ring_2b", "permissions": [{}]}}"#,
        rights.join(", ")
    )
}

/// The files of a version that calls itself so.
pub fn files(version: &str, rights: &[&str]) -> Vec<(&'static str, String)> {
    vec![
        ("entry.mjs", TOOLS.replace("VERSION", version)),
        ("organ.json", manifest(rights)),
    ]
}

/// Lays a version into the store. Nobody has accepted it yet.
pub fn staged(lab: &mut Lab, id: &str, ring: &str, files: &[(&str, String)]) -> String {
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
pub fn accepted(lab: &mut Lab, change: &str, files: &[(&str, String)]) -> String {
    let mut wish = lab.wish_as(change, PART, "mcp_policy", "ring_2b", change);
    let sha256 = staged(lab, PART, "ring_2b", files);
    wish["sha256"] = json!(sha256);
    ok(&mut lab.system, "promotion.propose", wish);
    let receipt = "a".repeat(64);
    lab.raw(&format!("UPDATE evolution_candidates SET conformance_receipt_sha256 = '{receipt}' WHERE candidate_id = '{change}'"));
    comes_into_canary(lab, change);
    sha256
}

pub fn comes_into_canary(lab: &mut Lab, change: &str) {
    lab.decide(change, "accept", "owner", 0.0);
    lab.approve(change);
    lab.step("promotion.start_shadow", change);
    let story = lab.step("promotion.start_canary", change);
    assert_eq!(story["status"], "canary", "{story}");
}

/// The same, and in use for everybody.
pub fn in_use(lab: &mut Lab, change: &str, files: &[(&str, String)]) -> String {
    let sha256 = accepted(lab, change, files);
    lab.sessions(change, 20, |_| Task::Good);
    let story = lab.step("promotion.promote", change);
    assert_eq!(story["status"], "promoted", "{story}");
    sha256
}

/// A run of a person in a real project.
pub struct Run {
    pub id: String,
    pub root: PathBuf,
    pub lease: i64,
}

impl Run {
    pub fn new(lab: &mut Lab, id: &str) -> Self {
        let root = project(&lab.home);
        let made = submitted_in(&mut lab.system, id, &root, "ask");
        Self {
            id: id.to_owned(),
            root,
            lease: made["run"]["lease_epoch"].as_i64().unwrap(),
        }
    }

    pub fn ask(&self, sha256: &str, tool: &str, args: Value) -> Value {
        json!({"run_id": self.id, "lease_epoch": self.lease, "artifact_id": PART, "sha256": sha256,
               "input": {"tool": tool, "args": args}})
    }

    pub fn answer(&self, system: &mut Client, sha256: &str, tool: &str, args: Value) -> Value {
        let told = ok(system, METHOD, self.ask(sha256, tool, args));
        assert_eq!(told["refusal"], Value::Null, "{told}");
        assert_eq!(told["end"], "exited");
        told["answer"].clone()
    }

    pub fn refusal(&self, system: &mut Client, sha256: &str, tool: &str) -> (String, String) {
        let told = ok(system, METHOD, self.ask(sha256, tool, json!({})));
        assert_eq!(told["answer"], Value::Null, "{told}");
        let word = |value: &Value| value.as_str().unwrap().to_owned();
        (word(&told["end"]), word(&told["refusal"]["code"]))
    }
}

/// The folders in which parts of this home work.
pub fn places(lab: &Lab) -> usize {
    let home = lab.home.path().canonicalize().unwrap();
    let prefix = format!("hk-{}-", &sha256(home.to_str().unwrap().as_bytes())[..6]);
    let all = fs::read_dir(std::env::temp_dir()).unwrap();
    all.filter(|entry| {
        let name = entry.as_ref().unwrap().file_name();
        name.to_string_lossy().starts_with(&prefix)
    })
    .count()
}

/// The folder in which the only part of this home works now.
pub fn place_of(lab: &Lab) -> String {
    let home = lab.home.path().canonicalize().unwrap();
    let digest = sha256(home.to_str().unwrap().as_bytes());
    let prefix = format!("hk-{}-", &digest[..6]);
    let all = fs::read_dir(std::env::temp_dir()).unwrap();
    let mut names = all.map(|one| one.unwrap().file_name().to_string_lossy().into_owned());
    names.find(|name| name.starts_with(&prefix)).unwrap()
}

/// The command lines of this computer that name the folder of a part.
fn commands_in(place: &str) -> Vec<String> {
    let all = Command::new("/bin/ps").args(["-axo", "command="]).output();
    let all = String::from_utf8_lossy(&all.unwrap().stdout).into_owned();
    let of_it = all.lines().filter(|line| line.contains(place));
    of_it.map(str::to_owned).collect()
}

/// The programs of this kernel that work in the folder of a part.
pub fn at_work(place: &str) -> usize {
    commands_in(place).len()
}

/// Waits until the program of the only part of this home is there, and names its folder. The folder comes before the program, and the check of
/// the wall names it too. Only the program is told what it may read.
pub fn begun_in(lab: &Lab) -> String {
    until(|| places(lab) == 1);
    let place = place_of(lab);
    until(|| {
        let mut all = commands_in(&place).into_iter();
        all.any(|line| line.contains("--allow-fs-read="))
    });
    place
}

/// A run of another origin than a person, with this class of tools.
pub fn trying(lab: &mut Lab, origin: &str, class: &str) -> Run {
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
pub fn until(mut is_so: impl FnMut() -> bool) {
    let end = Instant::now() + LONG / 2;
    while !is_so() {
        assert!(Instant::now() < end, "it never happens");
        std::thread::sleep(Duration::from_millis(20));
    }
}
