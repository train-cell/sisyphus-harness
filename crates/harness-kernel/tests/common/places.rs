//! A run with a place of the owner, and a stand-in for Docker.

#[path = "../../../harness-trust/tests/common/daemon.rs"]
pub mod daemon;

use super::kills::{armed, assert_proof, killed_at_a_fault_point, wait_death};
use super::machine::{decision, ok, project, run_in, start_with_vault};
use super::{Client, Home, Kernel};
use daemon::Daemon;
use serde_json::{Value, json};
use std::path::PathBuf;

pub const RUN: &str = "run-1";

pub struct Scene {
    // The kernel ends before the daemon that it asks.
    pub kernel: Option<Kernel>,
    pub home: Home,
    pub daemon: Daemon,
    pub root: PathBuf,
    pub lease: i64,
}

/// The switch for one kind of place, as the owner turns it.
pub fn switch(kind: &str, is_on: bool) -> Value {
    json!({
        "flag_id": format!("backend.{kind}"), "model_id": "*", "proven_benefit": false,
        "value": {"kind": "switch", "value": is_on}, "default_value": {"kind": "switch", "value": false},
    })
}

/// A run that a person leads, and the container `tests`, whose switch is on.
pub fn scene() -> Scene {
    scene_with(|_| {})
}

/// The same, with another entry for the container.
pub fn scene_with(change: impl FnOnce(&mut Value)) -> Scene {
    let (home, daemon) = (Home::new(), Daemon::new());
    let kernel = start_with_vault(&home, &[]);
    let root = project(&home);
    let lease = run_in(&mut home.system(), RUN, &root, "ask");
    let mut entry = daemon.entry("tests");
    change(&mut entry);
    let mut owner = home.owner();
    ok(&mut owner, "flags.set", switch("docker", true));
    ok(&mut owner, "trust.place_add", json!({"place": entry}));
    Scene {
        kernel: Some(kernel),
        home,
        daemon,
        root,
        lease,
    }
}

pub fn sh(text: &str) -> Value {
    json!(["/bin/sh", "-c", text])
}

/// A wish for a container, as a tool asks about it.
pub fn request(place: &str, argv: &Value) -> Value {
    json!({"permission": "container_run", "tool_class": "shell", "target": place, "command": {"argv": argv}})
}

impl Scene {
    pub fn question(&self, id: &str, request: &Value) -> Value {
        json!({"command_id": id, "run_id": RUN, "lease_epoch": self.lease, "request": request})
    }

    /// A yes of the owner to these words in `tests`.
    pub fn yes(&self, id: &str, argv: &Value) -> Value {
        let question = self.question(id, &request("tests", argv));
        let asked = ok(&mut self.home.system(), "trust.approval_create", question);
        let approval_id = asked["approval"]["approval_id"].clone();
        ok(
            &mut self.home.owner(),
            "trust.approval_resolve",
            decision(&approval_id, true, 0),
        );
        approval_id
    }

    pub fn run(&self, id: &str, argv: &Value, approval_id: &Value) -> Value {
        json!({"command_id": id, "run_id": RUN, "lease_epoch": self.lease, "place": "tests", "argv": argv,
               "approval_id": approval_id})
    }

    pub fn stop(&mut self) {
        if let Some(mut kernel) = self.kernel.take() {
            kernel.stop();
        }
    }

    pub fn start(&mut self) {
        self.stop();
        self.kernel = Some(start_with_vault(&self.home, &[]));
    }

    /// Sends one call to a kernel that dies at this point.
    pub fn killed_at(&mut self, point: &str, params: &Value) {
        self.stop();
        let marker = self.home.marker(&format!("marker-{point}"));
        let point_armed = armed(point);
        let fault = [
            ("HARNESS_FAULT", point_armed.as_str()),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
        ];
        let mut doomed = start_with_vault(&self.home, &fault);
        let mut client: Client = self.home.system();
        let line = json!({"jsonrpc": "2.0", "id": "doomed-1", "method": "trust.run_place", "params": params});
        client.send_raw(&line.to_string());
        assert!(
            client.read_raw().is_none(),
            "{point}: no answer from a killed kernel"
        );
        assert!(killed_at_a_fault_point(wait_death(&mut doomed)), "{point}");
        assert_proof(&marker, point, doomed.child.id());
    }

    pub fn records(&self) -> PathBuf {
        self.home.path().join("state/containers")
    }

    /// The names of the records of containers.
    pub fn left(&self) -> Vec<String> {
        let found = std::fs::read_dir(self.records())
            .into_iter()
            .flatten()
            .flatten();
        found
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect()
    }

    /// Waits until no container and no record is there.
    pub fn nothing_is_left(&self) {
        daemon::wait_for(|| {
            let is_empty = self.left().is_empty() && self.daemon.containers().is_empty();
            is_empty.then_some(())
        });
    }
}
