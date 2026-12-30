//! A home whose kernel reads a machine that the test describes, and keeps nothing awake.

use super::{Client, Home, Kernel, spawn_with_env, wait_for_socket};
use serde_json::{Value, json};
use std::path::PathBuf;

pub const PROJECT: &str = "proj-alpha";

/// What a kernel of a test starts in the place of the program that keeps the screen on.
pub const KEEPS_AWAKE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/common/keeps-awake.sh");

impl Home {
    /// Writes a file of the described machine.
    pub fn machine(&self, name: &str, text: &str) {
        let path = self.machine_folder().join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    pub fn machine_folder(&self) -> PathBuf {
        self.marker("machine")
    }

    /// A machine with room for background work.
    pub fn calm(&self) {
        self.machine(
            "proc/meminfo",
            "MemTotal: 16384000 kB\nMemAvailable: 8192000 kB\n",
        );
        self.machine("proc/loadavg", "0.00 0.05 0.01 1/500 12345\n");
        std::fs::create_dir_all(self.machine_folder().join("sys/class/power_supply")).unwrap();
    }

    /// Runs on its battery with this charge.
    pub fn battery(&self, percent: u8) {
        let folder = "sys/class/power_supply/BAT0";
        self.machine(&format!("{folder}/type"), "Battery\n");
        self.machine(&format!("{folder}/capacity"), &format!("{percent}\n"));
        self.machine(&format!("{folder}/status"), "Discharging\n");
    }

    /// Writes a settings file that only this user can change.
    pub fn config(&self, name: &str, text: &str) {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        let folder = self.path().join("config");
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&folder)
            .unwrap();
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(folder.join(name))
            .unwrap();
        std::io::Write::write_all(&mut file, text.as_bytes()).unwrap();
    }

    pub fn switches(&self, evolution: bool, growth: bool) {
        self.config(
            "killswitch.json",
            &json!({"evolution_enabled": evolution, "growth_enabled": growth}).to_string(),
        );
    }

    #[track_caller]
    pub fn client(&self, token: &str) -> Client {
        let mut client = Client::connect(&self.socket());
        let answer = client.handshake(Some(&self.token(token)));
        assert!(answer.get("result").is_some(), "{answer}");
        client
    }

    #[track_caller]
    pub fn owner(&self) -> Client {
        self.client("owner.token")
    }

    #[track_caller]
    pub fn system(&self) -> Client {
        self.client("system.token")
    }
}

/// Starts the kernel on a calm machine.
pub fn start_calm(home: &Home) -> Kernel {
    home.calm();
    start_on_machine(home, &[])
}

/// Starts a kernel with this shell script in the place of the code program.
pub fn start_with_code_program(home: &Home, script: &str) -> Kernel {
    use std::os::unix::fs::PermissionsExt;
    home.calm();
    let folder = home.marker("bin");
    std::fs::create_dir(&folder).unwrap();
    let (kernel, code) = (folder.join("harness-kernel"), folder.join("harness-code"));
    std::fs::copy(super::kernel_binary(), &kernel).unwrap();
    std::fs::write(&code, format!("#!/bin/sh\n{script}\n")).unwrap();
    std::fs::set_permissions(&code, std::fs::Permissions::from_mode(0o700)).unwrap();
    let machine = home.machine_folder();
    let env = [
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", KEEPS_AWAKE),
    ];
    let kernel = super::spawn_program(&kernel, &home.path(), &[], &env);
    wait_for_socket(&home.socket());
    kernel
}

/// Starts the kernel on the machine that the test has described before.
pub fn start_on_machine(home: &Home, env: &[(&str, &str)]) -> Kernel {
    let machine = home.machine_folder();
    let mut all = vec![
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", KEEPS_AWAKE),
    ];
    all.extend(env);
    let kernel = spawn_with_env(home, &all);
    wait_for_socket(&home.socket());
    kernel
}

/// Starts a kernel whose secrets, and with them the key of the approvals, are there again after a restart.
pub fn start_with_vault(home: &Home, env: &[(&str, &str)]) -> Kernel {
    use std::os::unix::fs::PermissionsExt;
    home.calm();
    let machine = home.machine_folder();
    let passphrase = home.marker("passphrase");
    std::fs::write(&passphrase, "μόνο για δοκιμή, 24 letters").unwrap();
    std::fs::set_permissions(&passphrase, std::fs::Permissions::from_mode(0o600)).unwrap();
    let options = [
        "--secret-store",
        "vault",
        "--vault-passphrase-file",
        passphrase.to_str().unwrap(),
    ];
    let mut all = vec![("HARNESS_SENSORS", machine.to_str().unwrap())];
    all.extend(env);
    let kernel = super::spawn_with(&home.path(), &options, &all);
    wait_for_socket(&home.socket());
    kernel
}

/// A command as a shell reads it.
pub fn shell(text: &str) -> Value {
    json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}})
}

/// Asks about a command. The answer has the record and the short code.
pub fn ask(client: &mut Client, id: &str, run: &str, lease: i64, text: &str) -> Value {
    ok(
        client,
        "trust.approval_create",
        json!({"command_id": id, "run_id": run, "lease_epoch": lease, "request": shell(text)}),
    )
}

/// The answer of the owner at this computer.
pub fn decision(approval_id: &Value, yes: bool, revision: i64) -> Value {
    json!({
        "approval_id": approval_id, "decision": if yes { "approved" } else { "denied" },
        "decided_by": {"kind": "owner", "id": "owner"}, "decided_by_surface": "tui",
        "decision_revision": revision, "decided_utc": "2026-12-23T10:00:00.000Z",
    })
}

/// The answer of a call that must succeed.
pub fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let answer = client.call(method, params);
    assert!(answer.get("result").is_some(), "{method}: {answer}");
    answer["result"].clone()
}

/// The code of a call that must be refused.
pub fn refused(client: &mut Client, method: &str, params: Value) -> String {
    let answer = client.call(method, params);
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("{method} must be refused: {answer}"))
        .to_owned()
}

pub fn session(client: &mut Client, id: &str, surface: &str) {
    ok(
        client,
        "ledger.session_create",
        json!({"session_id": id, "surface": surface, "mode": "ask", "model_profile": "default", "project_id": PROJECT}),
    );
}

/// A task contract for a run in a project folder.
pub fn contract(run: &str, session: &str, root: &str, caps: Value) -> Value {
    json!({
        "run_id": run, "session_id": session,
        "project": {"project_id": PROJECT, "root": root, "display_name": "Alpha"},
        "base_revision": null, "contract_revision": 1, "goal": "Διόρθωσε το bug",
        "acceptance_checks": [{"check_id": "tests", "kind": "command", "description": "a check",
                               "target": "cargo test", "required": true}],
        "mode": "ask", "editable_scope": ["."], "tool_classes": ["read", "write", "edit", "shell"],
        "privacy": {"local_only": true, "allowed_providers": []}, "caps": caps,
    })
}

/// A real project folder beside the app home.
pub fn project(home: &Home) -> PathBuf {
    let root = home.marker("έργο");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("notes.md"), "πρώτη γραμμή\n").unwrap();
    root.canonicalize().unwrap()
}

/// A person's run in a real project, in this mode. The answer has its lease.
pub fn run_in(client: &mut Client, run: &str, root: &std::path::Path, mode: &str) -> i64 {
    submitted_in(client, run, root, mode)["run"]["lease_epoch"]
        .as_i64()
        .unwrap()
}

/// The same, with the whole answer: it has the token of the worker too.
pub fn submitted_in(client: &mut Client, run: &str, root: &std::path::Path, mode: &str) -> Value {
    let session_id = format!("sess-{run}");
    session(client, &session_id, "tui");
    let caps = json!({"max_tokens": 1000});
    let mut contract = contract(run, &session_id, root.to_str().unwrap(), caps);
    contract["mode"] = json!(mode);
    submit(client, contract, json!({}))
}

/// Everything that a kernel keeps, by name and content. Tokens, sockets and the log are no state.
pub fn state(home: &Home) -> std::collections::BTreeMap<String, Vec<u8>> {
    fn collect(folder: &std::path::Path, into: &mut std::collections::BTreeMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let is_state = !path.ends_with("home/run") && !path.ends_with("home/logs");
            if path.is_dir() && is_state {
                collect(&path, into);
            } else if path.is_file() {
                let name = path.to_string_lossy().into_owned();
                // The index of the readers is no content.
                if !name.ends_with("-shm") {
                    into.insert(name, std::fs::read(&path).unwrap());
                }
            }
        }
    }
    let mut found = std::collections::BTreeMap::new();
    collect(&home.path(), &mut found);
    found
}

/// Fails when anything that the kernel keeps is not as it was.
pub fn assert_unchanged(home: &Home, before: &std::collections::BTreeMap<String, Vec<u8>>) {
    let now = state(home);
    let names: std::collections::BTreeSet<&String> = before.keys().chain(now.keys()).collect();
    let changed: Vec<&&String> = names
        .iter()
        .filter(|name| before.get(**name) != now.get(**name))
        .collect();
    assert!(changed.is_empty(), "a refused call changed {changed:?}");
}

/// Submits a run; `more` are further members of the request.
pub fn submit(client: &mut Client, contract: Value, more: Value) -> Value {
    let run = contract["run_id"].as_str().unwrap().to_owned();
    let mut request = json!({"command_id": format!("cmd-{run}"), "contract": contract});
    for (name, value) in more.as_object().unwrap() {
        request[name] = value.clone();
    }
    ok(client, "run.submit", request)
}

/// A session of a person with one run in it.
pub fn person_with_run(home: &Home, run: &str, caps: Value) {
    let mut system = home.system();
    session(&mut system, "sess-person", "tui");
    submit(
        &mut system,
        contract(run, "sess-person", "/Users/example/project", caps),
        json!({}),
    );
}

pub fn git(root: &std::path::Path, arguments: &[&str]) {
    let done = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@localhost", "-C"])
        .arg(root)
        .args(arguments)
        .output()
        .unwrap();
    assert!(done.status.success(), "{done:?}");
}

/// Puts everything in this folder into a repository of its own.
pub fn repository(root: &std::path::Path) {
    git(root, &["init", "-q"]);
    git(root, &["add", "."]);
    git(root, &["commit", "-q", "-m", "x"]);
}

/// A worktree of the repository of this folder, beside the app home.
pub fn copy_of(home: &Home, root: &std::path::Path, name: &str) -> PathBuf {
    let copy = home.marker(name);
    git(
        root,
        &["worktree", "add", "-q", "--detach", copy.to_str().unwrap()],
    );
    copy.canonicalize().unwrap()
}

/// Somebody changes an approval in the ledger itself, behind the back of the kernel: its record (`record_json`) or what is sealed beside it
/// (`bound_json`).
pub fn rewrite(home: &Home, id: &Value, column: &str, change: impl Fn(&mut Value)) {
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let id = id.as_str().unwrap();
    let text: String = ledger
        .query_row(
            &format!("SELECT {column} FROM sealed_approvals WHERE approval_id = ?1"),
            [id],
            |row| row.get(0),
        )
        .unwrap();
    let mut kept: Value = serde_json::from_str(&text).unwrap();
    change(&mut kept);
    let text = harness_protocol::canonical::canonical_json(&kept);
    let changed = ledger
        .execute(
            &format!("UPDATE sealed_approvals SET {column} = ?2 WHERE approval_id = ?1"),
            [id, &text],
        )
        .unwrap();
    assert_eq!(changed, 1);
}
