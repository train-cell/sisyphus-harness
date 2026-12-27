//! A kernel that is killed while a container runs, or in one of the steps before and after it (D71): no container is left, a command that may
//! have run is never run again by itself, and one that has not begun keeps its yes.
#![cfg(target_os = "macos")]
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test stops at the first surprise"
)]

mod common;

use common::machine::{ok, refused};
use common::places::daemon::wait_for;
use common::places::{RUN, Scene, scene, sh};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::fs;

const TEXT: &str = "echo once >> count.txt; sleep 600";

fn count(scene: &Scene) -> usize {
    fs::read_to_string(scene.root.join("count.txt")).map_or(0, |text| text.lines().count())
}

/// The program never ends by itself, so whoever finds it gone knows that somebody has ended it.
fn kill_and_start_again(point: &str) -> (Scene, Value) {
    let mut scene = scene();
    let argv = sh(TEXT);
    let run = scene.run("cmd-run", &argv, &scene.yes("cmd-q", &argv));
    scene.killed_at(point, &run);
    scene.start();
    scene.nothing_is_left();
    (scene, run)
}

#[test]
fn a_kill_before_the_effect_keeps_the_yes() {
    let (scene, mut run) = kill_and_start_again("kernel.sandbox.after_intent");
    assert_eq!(count(&scene), 0);
    assert_eq!(scene.daemon.call("run"), None);
    // The same command runs now, once.
    run["wall_ms"] = Value::Null;
    run.as_object_mut().unwrap().remove("wall_ms");
    std::thread::scope(|scope| {
        let running = scope.spawn(|| ok(&mut scene.home.system(), "trust.run_place", run.clone()));
        wait_for(|| (count(&scene) == 1).then_some(()));
        let stop = json!({"command_id": "cmd-stop", "run_id": RUN});
        ok(&mut scene.home.system(), "trust.kill_sandbox", stop);
        assert_eq!(running.join().unwrap()["end"], "stopped");
    });
    scene.nothing_is_left();
}

#[test]
fn a_kill_in_a_step_after_the_effect_leaves_no_container_and_runs_nothing_again() {
    for point in [
        "kernel.sandbox.after_effect",
        "kernel.sandbox.after_dispatch",
        "kernel.container.after_record",
    ] {
        let (scene, run) = kill_and_start_again(point);
        assert_eq!(count(&scene), 0, "{point}");
        assert_eq!(scene.daemon.call("run"), None, "{point}");
        let mut system = scene.home.system();
        assert_eq!(
            refused(&mut system, "trust.run_place", run),
            "ERR_NEEDS_REVIEW",
            "{point}"
        );
    }
}

#[test]
fn a_kill_right_after_the_start_leaves_no_container() {
    let (scene, run) = kill_and_start_again("kernel.container.after_start");
    assert!(count(&scene) <= 1);
    let mut system = scene.home.system();
    assert_eq!(
        refused(&mut system, "trust.run_place", run),
        "ERR_NEEDS_REVIEW"
    );
}

/// The command has ended, and its container with it. Only its answer is lost.
#[test]
fn a_kill_after_the_command_runs_it_not_again() {
    let mut scene = scene();
    let argv = sh("echo once >> count.txt");
    let run = scene.run("cmd-run", &argv, &scene.yes("cmd-q", &argv));
    scene.killed_at("kernel.sandbox.after_run", &run);
    scene.start();
    scene.nothing_is_left();
    let mut system = scene.home.system();
    assert_eq!(
        refused(&mut system, "trust.run_place", run),
        "ERR_NEEDS_REVIEW"
    );
    assert_eq!(count(&scene), 1);
}

/// Sends the command and waits until it works in its container.
fn running() -> (Scene, common::Client) {
    let scene = scene();
    let argv = sh(TEXT);
    let run = scene.run("cmd-run", &argv, &scene.yes("cmd-q", &argv));
    let mut client = scene.home.system();
    let line =
        json!({"jsonrpc": "2.0", "id": "doomed", "method": "trust.run_place", "params": run});
    client.send_raw(&line.to_string());
    // An answer before that is a refusal, and it says why.
    wait_for(|| {
        let answer = client.has_message().then(|| client.read_raw());
        assert_eq!(answer, None, "the command has not begun");
        (count(&scene) == 1).then_some(())
    });
    assert_eq!(scene.daemon.containers().len(), 1);
    (scene, client)
}

fn kill_kernel(scene: &mut Scene) {
    let mut kernel = scene.kernel.take().unwrap();
    kill(
        Pid::from_raw(kernel.child.id().cast_signed()),
        Signal::SIGKILL,
    )
    .unwrap();
    kernel.child.wait().unwrap();
}

/// No other kernel has to come: the holder does it.
#[test]
fn a_killed_kernel_takes_its_container_with_it() {
    let (mut scene, _client) = running();
    kill_kernel(&mut scene);
    scene.nothing_is_left();
}

/// Kernel and holder are the same program, so somebody can kill both by their name. A loss of power is the same for what is on the disk.
#[test]
fn the_next_start_removes_the_container_when_both_were_killed() {
    let (mut scene, _client) = running();
    let kernel = Pid::from_raw(scene.kernel.as_ref().unwrap().child.id().cast_signed());
    // First the kernel stands still, or it would do the work of the killed holder.
    kill(kernel, Signal::SIGSTOP).unwrap();
    scene.daemon.kill_holder(&scene.records());
    kill_kernel(&mut scene);
    assert_eq!(scene.daemon.containers().len(), 1);
    assert_eq!(scene.left(), scene.daemon.containers());
    scene.start();
    scene.nothing_is_left();
    assert_eq!(count(&scene), 1);
}

/// Nobody can say to which container this record belongs, so a person has to look. The log has its name and what to do, and after that it is
/// silent.
#[test]
fn a_record_that_nobody_can_read_is_named_in_the_log() {
    let mut scene = scene();
    scene.stop();
    let name = format!("harness-{}", "0".repeat(32));
    let folder = scene.records().join(&name);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("record.json"), r#"{"v": 2}"#).unwrap();
    let said = |scene: &Scene| {
        let log = fs::read_to_string(scene.home.path().join("logs/kernel.log")).unwrap_or_default();
        let lines = log.lines().filter(|line| line.contains(&name));
        lines.map(str::to_owned).collect::<Vec<_>>()
    };
    scene.start();
    let first = said(&scene);
    assert_eq!(first.len(), 1, "{first:?}");
    for part in [
        format!("docker rm --force {name}"),
        format!("state/containers/{name}"),
    ] {
        assert!(first[0].contains(&part), "{first:?}");
    }
    assert!(folder.exists());
    fs::remove_dir_all(&folder).unwrap();
    scene.start();
    assert_eq!(said(&scene), first);
}

/// Docker sleeps when the kernel starts again. The start does not wait for it, and the container goes when Docker is there.
#[test]
fn a_start_does_not_wait_for_docker() {
    let (mut scene, _client) = running();
    scene.daemon.say("away");
    kill_kernel(&mut scene);
    scene.start();
    assert_eq!(scene.left(), scene.daemon.containers());
    ok(&mut scene.home.system(), "trust.place_list", json!({}));
    scene.daemon.stop_saying("away");
    scene.nothing_is_left();
}
