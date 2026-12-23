//! A kernel killed between the steps of an answer and of a command (plan §8.4, Appendix B): an approval is used once, and a command that may have
//! run is never run again by itself.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::kills::{armed, assert_proof, killed_at_a_fault_point, wait_death};
use common::machine::{decision, ok, project, refused, run_in, shell, start_with_vault};
use serde_json::{Value, json};
use std::path::PathBuf;

const RUN: &str = "run-1";
const COMMAND: &str = "sh -c 'echo once >> count.txt'";

struct Scene {
    home: Home,
    root: PathBuf,
    lease: i64,
    approval: Value,
}

/// A run with a question about `COMMAND`.
fn scene(is_answered: bool) -> Scene {
    let home = Home::new();
    let mut kernel = start_with_vault(&home, &[]);
    let root = project(&home);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &root, "ask");
    let wish = json!({"command_id": "cmd-q", "run_id": RUN, "lease_epoch": lease, "request": shell(COMMAND)});
    let question = ok(&mut system, "trust.approval_create", wish);
    let approval = question["approval"]["approval_id"].clone();
    if is_answered {
        ok(
            &mut home.owner(),
            "trust.approval_resolve",
            decision(&approval, true, 0),
        );
    }
    kernel.stop();
    Scene {
        home,
        root,
        lease,
        approval,
    }
}

impl Scene {
    /// Sends one call to a kernel that dies at this point.
    fn killed_at(&self, point: &str, token: &str, method: &str, params: &Value) {
        let marker = self.home.marker(&format!("marker-{point}"));
        let fault = [
            ("HARNESS_FAULT", armed(point)),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap().to_owned()),
        ];
        let fault: Vec<(&str, &str)> = fault
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect();
        let mut doomed = start_with_vault(&self.home, &fault);
        let mut client = self.home.client(token);
        let line = json!({"jsonrpc": "2.0", "id": "doomed-1", "method": method, "params": params});
        client.send_raw(&line.to_string());
        assert!(
            client.read_raw().is_none(),
            "{point}: no answer from a killed kernel"
        );
        assert!(killed_at_a_fault_point(wait_death(&mut doomed)), "{point}");
        assert_proof(&marker, point, doomed.child.id());
    }

    fn run(&self) -> Value {
        json!({"command_id": "cmd-run", "run_id": RUN, "lease_epoch": self.lease, "request": shell(COMMAND),
               "approval_id": self.approval})
    }

    fn count(&self) -> usize {
        std::fs::read_to_string(self.root.join("count.txt")).map_or(0, |text| text.lines().count())
    }

    fn review(&self) -> Value {
        ok(
            &mut self.home.system(),
            "run.review",
            json!({"run_id": RUN}),
        )
    }
}

#[test]
fn an_answer_killed_before_it_was_given_is_given_by_the_retry() {
    let scene = scene(false);
    let mut yes = decision(&scene.approval, true, 0);
    yes["command_id"] = json!("cmd-yes");
    scene.killed_at(
        "kernel.guarded_intent.after_intent",
        "owner.token",
        "trust.approval_resolve",
        &yes,
    );
    let _kernel = start_with_vault(&scene.home, &[]);
    assert_eq!(
        scene.review()["approvals"]["questions"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "it still waits"
    );
    let answer = ok(&mut scene.home.owner(), "trust.approval_resolve", yes);
    assert_eq!(answer["status"], json!("approved"));
}

#[test]
fn an_answer_killed_after_it_was_given_is_the_answer_of_the_retry() {
    let scene = scene(false);
    let mut no = decision(&scene.approval, false, 0);
    no["command_id"] = json!("cmd-no");
    scene.killed_at(
        "kernel.guarded_intent.after_act",
        "owner.token",
        "trust.approval_resolve",
        &no,
    );
    let _kernel = start_with_vault(&scene.home, &[]);
    assert_eq!(
        scene.review()["approvals"]["questions"],
        json!([]),
        "it has its answer"
    );
    let answer = ok(&mut scene.home.owner(), "trust.approval_resolve", no);
    assert_eq!(
        answer,
        json!({"approval_id": scene.approval, "status": "denied", "decision_revision": 1,
               "answered_by": {"kind": "owner", "id": "owner"}})
    );
    assert_eq!(
        refused(&mut scene.home.system(), "trust.run_sandboxed", scene.run()),
        "ERR_DENIED"
    );
}

#[test]
fn a_command_killed_before_its_effect_runs_with_the_retry_and_the_same_yes() {
    let scene = scene(true);
    scene.killed_at(
        "kernel.sandbox.after_intent",
        "system.token",
        "trust.run_sandboxed",
        &scene.run(),
    );
    assert_eq!(scene.count(), 0);
    let _kernel = start_with_vault(&scene.home, &[]);
    assert_eq!(scene.review()["effects"], json!([]));
    let answer = ok(&mut scene.home.system(), "trust.run_sandboxed", scene.run());
    assert_eq!((&answer["code"], scene.count()), (&json!(0), 1));
}

#[test]
fn a_command_killed_after_its_effect_is_never_run_again_by_itself() {
    for (point, runs) in [
        ("kernel.sandbox.after_effect", 0),
        ("kernel.sandbox.after_dispatch", 0),
        ("kernel.sandbox.after_run", 1),
    ] {
        let scene = scene(true);
        scene.killed_at(point, "system.token", "trust.run_sandboxed", &scene.run());
        assert_eq!(scene.count(), runs, "{point}");
        let _kernel = start_with_vault(&scene.home, &[]);
        let review = scene.review();
        assert_eq!(review["effects"][0]["state"], json!("unknown"), "{point}");
        assert_eq!(review["run"]["state"], json!("reconciling"), "{point}");
        let mut system = scene.home.system();
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", scene.run()),
            "ERR_NEEDS_REVIEW",
            "{point}"
        );
        // Another command cannot use the same yes either, neither with the lease that ended with the kernel nor with the next one.
        let mut other = scene.run();
        other["command_id"] = json!("cmd-other");
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", other.clone()),
            "ERR_STALE_LEASE",
            "{point}: the lease of the time before the kill"
        );
        other["lease_epoch"] = review["run"]["lease_epoch"].clone();
        assert_eq!(
            refused(&mut system, "trust.run_sandboxed", other),
            "ERR_COMMAND_CONFLICT",
            "{point}"
        );
        assert_eq!(scene.count(), runs, "{point}");
    }
}

#[test]
fn a_command_that_can_change_nothing_runs_again_after_a_kill() {
    let scene = scene(true);
    let look = json!({"command_id": "cmd-look", "run_id": RUN, "lease_epoch": scene.lease, "request": shell("cat notes.md")});
    scene.killed_at(
        "kernel.sandbox.after_run",
        "system.token",
        "trust.run_sandboxed",
        &look,
    );
    let _kernel = start_with_vault(&scene.home, &[]);
    let answer = ok(&mut scene.home.system(), "trust.run_sandboxed", look);
    assert_eq!(
        (&answer["code"], &answer["effect_id"]),
        (&json!(0), &Value::Null)
    );
}
