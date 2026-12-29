//! A harness that changes itself: the real kernel in a small sealed checkout, on a clock that the test moves, with real sessions whose tasks
//! end well or badly.
//!
//! One thing is written by the test and not by its real maker: the word of the gate. It goes through the function of the ledger that the
//! kernel uses, with the rules of this build. How the gate comes to it, from real runs of the arena, stands in
//! `python/tests/harness_eval/gate` and `python/tests/harness_evolve/prove`.

use super::candidates::{wish, written};
use super::kills::{assert_proof, killed_at_a_fault_point, wait_death};
use super::machine::{contract, ok, refused, submit};
use super::seen::taught;
use super::work::{moves, receipt, token_of, worker};
use super::{Client, Home, Kernel, kernel_binary, spawn_program, wait_for_socket};
use harness_ledger::evolution::{candidates, gate, rollout};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_trust::approvals::{ApprovalKey, Approvals, MemoryApprovals, MemoryDevices};
use harness_trust::secrets::{Cost, Secret, VaultStore};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[path = "../../../harness-guards/tests/common/checkout.rs"]
pub mod checkout;

use checkout::Checkout;

pub const PILOT: &str = "proj-alpha";
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
pub const NIGHT: &str = "run-night";
const RULES: &[u8] = include_bytes!("../../../../policy/promotion.json");

/// How the task of a session goes.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Task {
    Good,
    Bad,
}

/// How many tokens a task needs with the versions that it has.
pub type Uses = fn(&BTreeMap<String, String>) -> i64;

pub struct Lab {
    pub home: Home,
    pub checkout: Checkout,
    program: PathBuf,
    pub kernel: Kernel,
    pub system: Client,
    pub owner: Client,
    /// How many tokens a session uses with the versions that it has. Without it no session asks a model.
    pub uses: Option<Uses>,
    /// The part that every session says it worked with.
    pub works_with: Option<&'static str>,
    moved_ms: i64,
    number: u32,
}

pub fn text(words: &str) -> String {
    format!("# Κανόνας\n\n{words}\n")
}

impl Lab {
    /// Everything that automatic promotion needs is there and on.
    pub fn new() -> Self {
        let mut lab = Self::in_its_first_state();
        ok(
            &mut lab.owner,
            "guards.set_autopromote",
            json!({"enabled": true}),
        );
        lab
    }

    /// Ring 0 is sealed, and the owner has not switched automatic promotion on.
    pub fn in_its_first_state() -> Self {
        let home = Home::new();
        home.calm();
        home.switches(true, true);
        std::fs::write(home.marker("clock"), "0").unwrap();
        std::fs::write(home.marker("passphrase"), "μόνο για δοκιμή, 24 letters").unwrap();
        super::owner_only(&home.marker("passphrase"));
        // The key is there before the first kernel, in a vault that opens as fast as one may.
        ApprovalKey::of(&vault_of(&home, Cost::LOWEST)).unwrap();
        let checkout = Checkout::sealed();
        let program = checkout.root.join("target/debug/harness-kernel");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::copy(kernel_binary(), &program).unwrap();
        let kernel = begin(&home, &program, &[]);
        let (system, owner) = (home.system(), home.owner());
        let mut lab = Self {
            home,
            checkout,
            program,
            kernel,
            system,
            owner,
            uses: None,
            works_with: None,
            moved_ms: 0,
            number: 0,
        };
        lab.night_shift();
        lab
    }

    /// The run of the calendar that asks for the trials. It goes on all the time.
    fn night_shift(&mut self) {
        ok(
            &mut self.system,
            "ledger.session_create",
            json!({"session_id": "sess-night", "surface": "cron", "mode": "ask", "model_profile": "default", "project_id": PILOT}),
        );
        let wish = contract(
            NIGHT,
            "sess-night",
            "/Users/example/project",
            json!({"max_tokens": 1_000}),
        );
        let submitted = submit(&mut self.system, wish, json!({"origin_id": "cron_run"}));
        let token = token_of(&json!({"result": submitted}));
        ok(
            &mut worker(&self.home, &token),
            "run.append_event",
            moves(NIGHT, "running"),
        );
    }

    /// Starts the kernel again, after a stop or a kill.
    #[track_caller]
    pub fn again(&mut self, env: &[(&str, &str)]) {
        self.kernel.stop();
        self.kernel = begin(&self.home, &self.program, env);
        (self.system, self.owner) = (self.home.system(), self.home.owner());
    }

    pub fn pass(&mut self, ms: i64) {
        self.moved_ms += ms;
        std::fs::write(self.home.marker("clock"), self.moved_ms.to_string()).unwrap();
    }

    /// The same ledger, opened by the test.
    pub fn ledger(&self) -> Ledger {
        let path = self.home.path().join("state/ledger.sqlite");
        Ledger::open(&path, Arc::new(SystemClock), Arc::new(RandomIds)).unwrap()
    }

    fn next(&mut self) -> u32 {
        self.number += 1;
        self.number
    }

    // ---------- versions ----------

    pub fn stage(&mut self, artifact: &str, words: &str) -> String {
        self.stage_as(artifact, "prompt_module", "ring_2a", words)
    }

    pub fn stage_as(&mut self, artifact: &str, kind: &str, ring: &str, words: &str) -> String {
        let manifest = written(
            &self.home,
            artifact,
            kind,
            ring,
            &[("RULE.md", &text(words))],
        );
        let digest = manifest["sha256"].as_str().unwrap().to_owned();
        let ask = json!({"candidate": artifact, "manifest": manifest});
        ok(&mut self.system, "store.stage_candidate", ask);
        digest
    }

    pub fn live(&mut self, artifact: &str) -> Option<String> {
        let page = ok(
            &mut self.system,
            "store.list_artifacts",
            json!({"limit": 100}),
        );
        let items = page["items"].as_array().unwrap();
        let found = items.iter().find(|one| one["artifact_id"] == artifact)?;
        found["current_sha256"].as_str().map(str::to_owned)
    }

    /// Every file of every live part.
    pub fn live_files(&self) -> BTreeMap<String, String> {
        let root = self.home.path().join("store/artifacts");
        let mut found = BTreeMap::new();
        for part in std::fs::read_dir(root).unwrap() {
            let live = part.unwrap().path().join("live");
            let Ok(files) = std::fs::read_dir(&live) else {
                continue;
            };
            for file in files {
                let path = file.unwrap().path();
                let name = path.strip_prefix(self.home.path()).unwrap();
                found.insert(
                    name.to_str().unwrap().to_owned(),
                    std::fs::read_to_string(&path).unwrap(),
                );
            }
        }
        found
    }

    // ---------- changes ----------

    /// The call that proposes new words for a part, from its live version. `edit` changes what the test wants to be different.
    pub fn wish(
        &mut self,
        id: &str,
        artifact: &str,
        words: &str,
        edit: impl FnOnce(&mut Value),
    ) -> Value {
        let mut wish = self.wish_as(id, artifact, "prompt_module", "ring_2a", words);
        edit(&mut wish);
        wish
    }

    pub fn wish_as(
        &mut self,
        id: &str,
        artifact: &str,
        kind: &str,
        ring: &str,
        words: &str,
    ) -> Value {
        let cluster = format!("case-{}", self.next());
        self.wish_for(&cluster, id, artifact, (kind, ring), words)
    }

    pub fn wish_for(
        &mut self,
        cluster: &str,
        id: &str,
        artifact: &str,
        (kind, ring): (&str, &str),
        words: &str,
    ) -> Value {
        // The same part has one trial in a day.
        self.pass(DAY_MS + 1_000);
        let old = self.live(artifact);
        let new = self.stage_as(artifact, kind, ring, words);
        let lock = json!({"kind": "artifact", "name": artifact});
        let trial = json!({
            "cluster_id": cluster, "artifact_id": artifact, "part": if old.is_some() { "evolution" } else { "growth" },
            "run_id": NIGHT,
        });
        let ask = json!({"command_id": format!("trial-{id}"), "locks": [lock], "owner": id, "wait_ms": 0, "trial": trial});
        let begun = ok(&mut self.system, "guards.acquire_lock", ask);
        ok(
            &mut self.system,
            "guards.release_lock",
            json!({"locks": [lock], "owner": id}),
        );
        let trial_id = begun["trial"]["trial_id"].as_str().unwrap();
        let mut wish = wish(id, artifact, old.as_deref(), &new, trial_id);
        wish["cluster_id"] = json!(cluster);
        wish
    }

    /// What a person has taught, as the learning and then the engine write it down for them.
    pub fn lesson(&mut self, id: &str, artifact: &str, words: &str) {
        let kind = ("prompt_module", "ring_2a");
        let (case, said) = taught(id, artifact);
        ok(&mut self.system, "ledger.record_telemetry", said);
        let wish = self.wish_for(&case, id, artifact, kind, words);
        ok(&mut self.system, "promotion.propose", wish);
    }

    /// A lesson that its person has read and wants.
    pub fn taught(&mut self, id: &str, artifact: &str, words: &str) {
        self.lesson(id, artifact, words);
        self.approve(id);
        assert_eq!(self.step("promotion.promote", id)["status"], "promoted");
    }

    /// The version that a change brings.
    pub fn wished(&self, id: &str) -> String {
        let candidate = candidates::get(&self.ledger(), id).unwrap();
        candidate.candidate_sha256
    }

    pub fn propose(
        &mut self,
        id: &str,
        artifact: &str,
        words: &str,
        edit: impl FnOnce(&mut Value),
    ) {
        let wish = self.wish(id, artifact, words, edit);
        ok(&mut self.system, "promotion.propose", wish);
    }

    /// The word of the gate, with this difference in success and with the mark of this kernel.
    pub fn decide(&mut self, id: &str, word: &str, decides: &str, difference: f64) {
        self.say(id, word, decides, difference);
        self.mark(id);
    }

    /// The same by somebody who can write into the ledger and does not have the key of the kernel.
    pub fn forge(&mut self, id: &str, word: &str, decides: &str) {
        self.say(id, word, decides, 0.0);
    }

    /// The newest word about a change gets the mark that the kernel gives it.
    pub fn mark(&self, id: &str) {
        let ledger = self.ledger();
        let (word, _) = rollout::word(&ledger, id).unwrap().unwrap();
        let mark = self.marks().mark_change(&word).unwrap();
        ledger
            .write(|tx| rollout::mark_word_in(tx, id, &mark))
            .unwrap();
    }

    /// The approvals of this home, with the key from its vault.
    fn marks(&self) -> Approvals {
        let key = ApprovalKey::of(&vault_of(&self.home, Cost::NORMAL)).unwrap();
        Approvals::new(
            Arc::new(MemoryApprovals::default()),
            Arc::new(MemoryDevices::default()),
            key,
        )
    }

    /// Another word in the place of the newest one, as whole as somebody without the key can make it.
    pub fn rewrite(&self, id: &str, said: &str) {
        let sha256 = sha256(said.as_bytes());
        self.raw(&format!("UPDATE gate_decisions SET decision_json = '{said}', decision_sha256 = '{sha256}' WHERE candidate_id = '{id}'"));
        self.any_sql(&format!(
            "UPDATE rollouts SET decision_sha256 = '{sha256}' WHERE candidate_id = '{id}'"
        ));
    }

    fn say(&self, id: &str, word: &str, decides: &str, difference: f64) {
        let ledger = self.ledger();
        let candidate = candidates::get(&ledger, id).unwrap();
        let (state, code) = if word == "accept" {
            ("passed", "PASS")
        } else {
            ("failed", "REJECT_REGRESSION")
        };
        let said = json!({
            "format": "gate_decision/1", "candidate_id": id, "artifact_id": candidate.artifact_id,
            "trust_ring": candidate.trust_ring, "candidate_sha256": candidate.candidate_sha256,
            "baseline_sha256": candidate.baseline_sha256, "experiment_id": "plan-one", "decision": word, "decides": decides,
            "checks": [{"check": "regression", "state": state, "code": code, "text": "για τη σύγκριση", "value": difference, "needed": -0.05}],
            "policy_sha256": sha256(RULES), "evidence_sha256": sha256(id.as_bytes()),
        });
        ledger
            .write(|tx| gate::decide_in(&ledger, tx, &said, false))
            .unwrap();
    }

    /// A change that the gate has accepted, so that nobody has to decide about it.
    pub fn accepted(&mut self, id: &str, artifact: &str, words: &str) {
        self.propose(id, artifact, words, |_| {});
        self.decide(id, "accept", "automatic", 0.0);
    }

    pub fn try_step(&mut self, method: &str, id: &str) -> Value {
        let number = self.next();
        let mut ask = json!({"command_id": format!("step-{number}"), "candidate_id": id});
        if method == "promotion.start_shadow" {
            ask["pilot_project_id"] = json!(PILOT);
        }
        self.system.call(method, ask)
    }

    pub fn step(&mut self, method: &str, id: &str) -> Value {
        let answer = self.try_step(method, id);
        assert!(answer.get("result").is_some(), "{method} {id}: {answer}");
        answer["result"].clone()
    }

    pub fn step_refused(&mut self, method: &str, id: &str) -> String {
        let answer = self.try_step(method, id);
        let code = answer["error"]["data"]["code"].as_str();
        code.unwrap_or_else(|| panic!("{method} {id}: {answer}"))
            .to_owned()
    }

    pub fn story(&mut self, id: &str) -> Value {
        ok(
            &mut self.owner,
            "promotion.rollout",
            json!({"candidate_id": id}),
        )
    }

    pub fn status(&mut self, id: &str) -> String {
        self.story(id)["status"].as_str().unwrap().to_owned()
    }

    /// From the word of the gate to the canary.
    pub fn in_canary(&mut self, id: &str, artifact: &str, words: &str) {
        self.accepted(id, artifact, words);
        self.step("promotion.start_shadow", id);
        let story = self.step("promotion.start_canary", id);
        assert_eq!(story["status"], "canary", "{story}");
    }

    /// Sessions until so many have had the new version.
    pub fn sessions(&mut self, id: &str, new: u32, task: impl Fn(&str) -> Task) {
        let mut had = 0;
        while had < new {
            let name = format!("{id}-{}", self.next());
            let went = self.session(&name, PILOT, |arms| {
                task(arms.get(id).map_or("live", String::as_str))
            });
            had += u32::from(went.arms.get(id).is_some_and(|arm| arm == "new"));
            if !went.arms.contains_key(id) {
                break;
            }
        }
    }

    /// The whole way of a change that does no harm.
    pub fn in_use(&mut self, id: &str, artifact: &str, words: &str) {
        self.in_use_with(id, artifact, words, 0.0);
    }

    /// The same, when the gate has seen this difference in success and it is small enough.
    pub fn in_use_with(&mut self, id: &str, artifact: &str, words: &str, difference: f64) {
        self.propose(id, artifact, words, |_| {});
        self.decide(id, "accept", "automatic", difference);
        self.step("promotion.start_shadow", id);
        self.step("promotion.start_canary", id);
        self.sessions(id, 20, |_| Task::Good);
        let story = self.step("promotion.promote", id);
        assert_eq!(story["status"], "promoted", "{story}");
    }

    // ---------- sessions ----------

    /// A new session of a project with one task that is still running.
    pub fn begun(&mut self, name: &str, project: &str) -> Begun {
        let (session, run) = (format!("sess-{name}"), format!("run-{name}"));
        ok(
            &mut self.system,
            "ledger.session_create",
            json!({"session_id": session, "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": project}),
        );
        let mut wish = contract(
            &run,
            &session,
            "/Users/example/project",
            json!({"max_tokens": 1_000}),
        );
        wish["project"]["project_id"] = json!(project);
        let submitted = submit(&mut self.system, wish, json!({}));
        let token = token_of(&json!({"result": submitted}));
        let arms = self.arms(&run);
        let mut worker = worker(&self.home, &token);
        ok(&mut worker, "run.append_event", moves(&run, "running"));
        if let Some(uses) = self.uses {
            self.asks_a_model(&run, uses(&arms));
        }
        let used = self.works_with.map(|part| {
            json!({"model_id": "small", "flags": [], "parts": [{"part_id": part, "tokens": 9}], "offered": []})
        });
        Begun {
            run,
            arms,
            used,
            worker,
        }
    }

    /// A new session of a project with one task. `task` says how it goes with the versions that it has.
    pub fn session(
        &mut self,
        name: &str,
        project: &str,
        task: impl FnOnce(&BTreeMap<String, String>) -> Task,
    ) -> Went {
        let begun = self.begun(name, project);
        let how = task(&begun.arms);
        begun.ends(how)
    }

    /// A request to a model of this computer, which has no price.
    pub fn asks_a_model(&mut self, run: &str, tokens: i64) {
        let wish = json!({"run_id": run, "lease_epoch": 0, "attempt": 1, "provider_id": "local", "tokens_high": tokens, "cost_usd_high": 0.0});
        let entry = ok(&mut self.system, "guards.reserve", wish);
        let used = json!({"run_id": run, "lease_epoch": 0, "entry_id": entry["entry_id"], "outcome": "used", "tokens": tokens, "cost_usd": 0.0});
        ok(&mut self.system, "guards.settle", used);
    }

    /// Asks for a trial of this part for this case, as the engine does.
    pub fn trial(&mut self, case: &str, artifact: &str) -> Value {
        let number = self.next();
        let lock = json!({"kind": "artifact", "name": artifact});
        let trial =
            json!({"cluster_id": case, "artifact_id": artifact, "part": "growth", "run_id": NIGHT});
        let owner = format!("engine-{number}");
        let ask = json!({"command_id": format!("wants-{number}"), "locks": [lock], "owner": owner, "wait_ms": 0, "trial": trial});
        let answer = self.system.call("guards.acquire_lock", ask);
        self.system.call(
            "guards.release_lock",
            json!({"locks": [lock], "owner": owner}),
        );
        answer
    }

    /// A run of the engine below the one that asked for the trial, and what it uses.
    pub fn compares(&mut self, run: &str, tokens: i64) {
        let caps = json!({"max_tokens": 1_000});
        let wish = contract(run, "sess-night", "/Users/example/project", caps);
        let submitted = submit(
            &mut self.system,
            wish,
            json!({"origin_id": "evolve_trial", "parent_run_id": NIGHT}),
        );
        let token = token_of(&json!({"result": submitted}));
        let mut worker = worker(&self.home, &token);
        ok(&mut worker, "run.append_event", moves(run, "running"));
        self.asks_a_model(run, tokens);
    }

    /// Which version a run has of each part that is watched or tried now, by the change.
    pub fn arms(&mut self, run: &str) -> BTreeMap<String, String> {
        let served = ok(
            &mut self.system,
            "promotion.versions",
            json!({"run_id": run}),
        );
        let versions = served["versions"].as_array().unwrap().iter();
        versions
            .map(|one| {
                let word = |name: &str| one[name].as_str().unwrap().to_owned();
                (word("candidate_id"), word("arm"))
            })
            .collect()
    }

    pub fn owner_refused(&mut self, method: &str, ask: Value) -> String {
        refused(&mut self.owner, method, ask)
    }
}

/// A task that is still running.
pub struct Begun {
    pub run: String,
    pub arms: BTreeMap<String, String>,
    used: Option<Value>,
    worker: Client,
}

impl Begun {
    pub fn has_new(&self, id: &str) -> bool {
        self.arms.get(id).is_some_and(|arm| arm == "new")
    }

    /// A step of it ends with this code.
    pub fn reaches(&mut self, code: &str) {
        let payload = json!({"tool": "write", "turn": 0, "call": 0, "ok": false, "code": code, "failure_key": "a".repeat(64)});
        let event = json!({"run_id": self.run, "event_type": "tool_result", "payload": payload});
        ok(&mut self.worker, "run.append_event", event);
    }

    pub fn ends(mut self, task: Task) -> Went {
        let run = self.run;
        ok(
            &mut self.worker,
            "run.append_event",
            moves(&run, "verifying"),
        );
        let end = match task {
            Task::Good => receipt(&run, "succeeded", None, "passed"),
            Task::Bad => receipt(&run, "failed", Some("checks_failed"), "failed"),
        };
        let mut ask = json!({"command_id": format!("end-{run}"), "run_id": run, "receipt": end});
        if let Some(used) = self.used {
            ask["used"] = used;
        }
        ok(&mut self.worker, "run.finish", ask);
        Went {
            run,
            arms: self.arms,
        }
    }
}

/// How a session went, with the version that it had of each change.
pub struct Went {
    pub run: String,
    pub arms: BTreeMap<String, String>,
}

/// The vault of a home. `cost` is the one of a new vault: one that is there keeps its own.
fn vault_of(home: &Home, cost: Cost) -> VaultStore {
    let passphrase = std::fs::read(home.marker("passphrase")).unwrap();
    let place = home.path().join("secrets/vault.enc");
    VaultStore::open_with(&place, &Secret::new(passphrase).unwrap(), cost).unwrap()
}

pub fn sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn begin(home: &Home, program: &std::path::Path, env: &[(&str, &str)]) -> Kernel {
    let (machine, clock) = (home.machine_folder(), home.marker("clock"));
    let passphrase = home.marker("passphrase");
    let mut all = vec![
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", super::machine::KEEPS_AWAKE),
        ("HARNESS_CLOCK", clock.to_str().unwrap()),
    ];
    all.extend(env);
    // The key of the owner's yes has to be there again after a restart.
    let options = [
        "--secret-store",
        "vault",
        "--vault-passphrase-file",
        passphrase.to_str().unwrap(),
    ];
    let kernel = spawn_program(program, &home.path(), &options, &all);
    wait_for_socket(&home.socket());
    kernel
}

impl Lab {
    /// The file that a person may edit.
    pub fn live_file(&self, artifact: &str) -> PathBuf {
        let part = self.home.path().join("store/artifacts").join(artifact);
        part.join("live/RULE.md")
    }

    /// The digest of the live files as somebody has left them.
    pub fn edited(&mut self, artifact: &str) -> Value {
        let ask = json!({"artifact_id": artifact});
        let report = ok(&mut self.owner, "store.check_drift", ask);
        assert_eq!(report["drifted"], true, "{report}");
        report["live"].clone()
    }

    /// The copy of the edited file that the store has put aside.
    pub fn edits_kept(&self, artifact: &str, edited: &Value) -> Option<String> {
        let part = self.home.path().join("store/artifacts").join(artifact);
        let copy = part.join("drift").join(edited.as_str().unwrap());
        std::fs::read_to_string(copy.join("RULE.md")).ok()
    }

    pub fn raw(&self, sql: &str) {
        let changed = self.ledger().write(|tx| Ok(tx.execute(sql, [])?));
        assert!(changed.unwrap() > 0, "{sql}");
    }

    pub fn any_sql(&self, sql: &str) {
        self.ledger()
            .write(|tx| Ok(tx.execute_batch(sql)?))
            .unwrap();
    }

    /// One text from the ledger.
    pub fn word(&self, sql: &str) -> String {
        let read =
            |tx: &harness_ledger::Transaction<'_>| Ok(tx.query_row(sql, [], |row| row.get(0))?);
        self.ledger().write(read).unwrap()
    }

    pub fn count(&self, sql: &str) -> i64 {
        let found = self
            .ledger()
            .write(|tx| Ok(tx.query_row(sql, [], |row| row.get(0))?));
        found.unwrap()
    }

    /// The owner takes a change back.
    pub fn undo(&mut self, id: &str, more: Value) -> Value {
        let number = self.next();
        let mut ask = json!({"command_id": format!("undo-{number}"), "candidate_id": id, "reason": "Δεν μου άρεσε"});
        for (name, value) in more.as_object().unwrap() {
            ask[name] = value.clone();
        }
        self.owner.call("promotion.roll_back", ask)
    }

    pub fn approve(&mut self, id: &str) -> Value {
        let ask = json!({"candidate_id": id, "candidate_sha256": self.wished(id)});
        ok(&mut self.owner, "promotion.approve", ask)
    }

    pub fn autopromote(&mut self, on: bool) {
        ok(
            &mut self.owner,
            "guards.set_autopromote",
            json!({"enabled": on}),
        );
    }
}

pub fn code_of(answer: &Value) -> &str {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no code")
}

// ---------- a kill in the middle ----------

impl Lab {
    /// The kernel dies by SIGKILL at this point while it does what was asked, and the next one starts.
    pub fn killed_at(&mut self, point: &str, method: &str, ask: &Value) {
        self.dead_at(point, method, ask);
        self.next_kernel();
    }

    /// The same, and nobody has started the next one.
    pub fn dead_at(&mut self, point: &str, method: &str, ask: &Value) {
        let marker = self.home.marker(&format!("marker-{point}"));
        std::fs::remove_file(&marker).ok();
        let armed = format!("{point}:1");
        self.again(&[
            ("HARNESS_FAULT", &armed),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
        ]);
        let call = json!({"jsonrpc": "2.0", "id": "armed", "method": method, "params": ask});
        // What goes by itself is asked by the system, and going back by the owner.
        let caller = if BY_THE_HARNESS.contains(&method) {
            &mut self.system
        } else {
            &mut self.owner
        };
        caller.send_raw(&call.to_string());
        assert!(caller.read_raw().is_none(), "{point}: an answer");
        let status = wait_death(&mut self.kernel);
        assert!(killed_at_a_fault_point(status), "{point}: {status}");
        assert_proof(&marker, point, self.kernel.child.id());
    }

    /// Starts the next kernel when the killed one is gone, and not when its last caller has heard that. The system closes the files of a killed
    /// program one after the other, the newest first, so for a moment the old socket still takes connections, as if the next kernel were there.
    #[track_caller]
    pub fn next_kernel(&mut self) {
        wait_death(&mut self.kernel);
        self.kernel = begin(&self.home, &self.program, &[]);
        (self.system, self.owner) = (self.home.system(), self.home.owner());
    }

    /// Switches of a live version that are not at their end.
    pub fn open_rows(&self) -> i64 {
        self.count(
            "SELECT count(*) FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted')",
        )
    }

    /// What this kernel could not do as it should, for whoever looks at its health.
    pub fn troubles(&mut self) -> Vec<Value> {
        let health = ok(&mut self.owner, "kernel.health", json!({}));
        health["troubles"].as_array().unwrap().clone()
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.home.path().join("logs/kernel.log")).unwrap()
    }

    /// A kernel that waits at this point until the test lets it go on. The call is sent, and the kernel is there now.
    pub fn held_at(&mut self, point: &str, method: &str, ask: &Value) -> Held {
        let number = self.next();
        let file = self.home.marker(&format!("hold-{number}"));
        let hold = format!("{point}:{}", file.to_str().unwrap());
        self.again(&[("HARNESS_HOLD", &hold)]);
        let mut caller = if BY_THE_HARNESS.contains(&method) {
            self.home.system()
        } else {
            self.home.owner()
        };
        let call = json!({"jsonrpc": "2.0", "id": "held", "method": method, "params": ask});
        caller.send_raw(&call.to_string());
        let here = PathBuf::from(format!("{}.here", file.to_str().unwrap()));
        let until = Instant::now() + Duration::from_secs(50);
        while !here.exists() {
            assert!(Instant::now() < until, "nobody came to {point}");
            std::thread::sleep(Duration::from_millis(5));
        }
        Held { caller, file }
    }
}

/// What the harness asks for by itself. The rest is a word of the owner.
const BY_THE_HARNESS: [&str; 3] = [
    "promotion.promote",
    "promotion.settle_drift",
    "store.archive_organ",
];

/// A call that waits in the middle.
pub struct Held {
    caller: Client,
    file: PathBuf,
}

impl Held {
    /// Whether it still stands there, without an answer.
    pub fn waits(&mut self) -> bool {
        !self.caller.has_message()
    }

    /// Lets it go on, and gives its answer.
    pub fn go_on(mut self) -> Value {
        std::fs::write(&self.file, "").unwrap();
        let answer = self.caller.read_raw().expect("an answer");
        serde_json::from_str(&answer).unwrap()
    }
}
