//! A home whose kernel reads a machine that the test describes, and keeps nothing awake but a `sleep`.

use super::{Client, Home, Kernel, spawn_with_env, wait_for_socket};
use serde_json::{Value, json};
use std::path::PathBuf;

pub const PROJECT: &str = "proj-alpha";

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

    pub fn client(&self, token: &str) -> Client {
        let mut client = Client::connect(&self.socket());
        let answer = client.handshake(Some(&self.token(token)));
        assert!(answer.get("result").is_some(), "{answer}");
        client
    }

    pub fn owner(&self) -> Client {
        self.client("owner.token")
    }

    pub fn system(&self) -> Client {
        self.client("system.token")
    }
}

/// Starts the kernel on a calm machine.
pub fn start_calm(home: &Home) -> Kernel {
    home.calm();
    start_on_machine(home, &[])
}

/// Starts the kernel on the machine that the test has described before.
pub fn start_on_machine(home: &Home, env: &[(&str, &str)]) -> Kernel {
    let machine = home.machine_folder();
    let mut all = vec![
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", "/bin/sleep"),
    ];
    all.extend(env);
    let kernel = spawn_with_env(home, &all);
    wait_for_socket(&home.socket());
    kernel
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
