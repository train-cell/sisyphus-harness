//! A command in a container: what Docker is asked, and that nothing is left after every kind of end. The kill of a real kernel is in
//! `crates/harness-kernel/tests/place_kill.rs`.
//!
//! These tests send signals only to programs that they started themselves.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::daemon::{Daemon, wait_for};
use common::warden;
use harness_protocol::contracts_generated::place_generated::Place;
use harness_trust::sandbox::holder::sweep;
use harness_trust::sandbox::{Asked, End, Outcome, PreparedContainer, Sandbox, SandboxSpec, Stop};
use harness_trust::{Code, Result, place};
use nix::unistd::getpgid;
use serde_json::{Value, json};
use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::PathBuf;
use std::time::Duration;

const HOME: &str = "00112233445566aa";

struct Scene {
    daemon: Daemon,
    project: PathBuf,
    records: PathBuf,
    entry: Value,
    spec: SandboxSpec,
    patience: Duration,
}

fn scene() -> Scene {
    let daemon = Daemon::new();
    let project = daemon.top().join("έργο");
    fs::create_dir_all(project.join("μονάδες")).unwrap();
    let mut spec = SandboxSpec::new(vec!["-".to_owned()], &project);
    spec.limits.wall = Duration::from_secs(60);
    Scene {
        records: daemon.top().join("records"),
        entry: daemon.entry("tests"),
        spec,
        project,
        daemon,
        patience: Duration::from_secs(30),
    }
}

impl Scene {
    fn prepare(&self, argv: &[&str]) -> Result<PreparedContainer> {
        self.prepare_until(argv, &Stop::default())
    }

    fn prepare_until(&self, argv: &[&str], stop: &Stop) -> Result<PreparedContainer> {
        let Place::Container(place) = place::parse(&self.entry).unwrap() else {
            panic!("{}", self.entry);
        };
        let argv: Vec<String> = argv.iter().map(|word| (*word).to_owned()).collect();
        let asked = Asked {
            place: &place,
            argv: &argv,
            folder: "μονάδες",
            home: HOME,
            project: &self.project,
            records: &self.records,
            patience: self.patience,
        };
        Sandbox::of_this_machine(warden())?.prepare_container(&self.spec, &asked, stop)
    }

    fn run(&self, text: &str) -> Result<Outcome> {
        self.run_until(text, &Stop::default())
    }

    fn run_until(&self, text: &str, stop: &Stop) -> Result<Outcome> {
        self.prepare(&["/bin/sh", "-c", text])?
            .write_down()?
            .start()?
            .wait(|| stop.is_set())
    }

    /// The names of the records that are left.
    fn left(&self) -> Vec<String> {
        let found = fs::read_dir(&self.records).into_iter().flatten().flatten();
        found
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect()
    }

    fn nothing_is_left(&self) {
        assert_eq!(self.left(), Vec::<String>::new());
        assert_eq!(self.daemon.containers(), Vec::<String>::new());
    }
}

#[test]
fn a_command_runs_in_its_container_and_nothing_is_left() {
    let scene = scene();
    let outcome = scene
        .run("printf 'Γειά σου'; echo oops >&2; basename \"$PWD\" > ../που; exit 3")
        .unwrap();
    assert_eq!(outcome.end, End::Exited(3));
    assert_eq!(outcome.stdout, "Γειά σου".as_bytes());
    assert_eq!(outcome.stderr, b"oops\n");
    let place = fs::read_to_string(scene.project.join("που")).unwrap();
    assert_eq!(place, "μονάδες\n");
    scene.nothing_is_left();
    let calls = scene.daemon.calls();
    let asked: Vec<&str> = calls.iter().map(|call| call[0].as_str()).collect();
    assert_eq!(asked, ["version", "image", "run", "ps"], "{calls:?}");
    assert!(calls[2].contains(&"--pull=never".to_owned()), "{calls:?}");
    assert!(
        calls[2].contains(&format!("harness.home={HOME}")),
        "{calls:?}"
    );
}

/// The words of a container are drawn from the plan of the command, so what nobody reads is closed here too.
#[test]
fn what_no_command_reads_is_closed_in_the_container() {
    let mut scene = scene();
    fs::write(scene.project.join(".env"), "x").unwrap();
    scene.spec.unreadable = vec![("**/.env".to_owned(), vec![])];
    scene.run("true").unwrap();
    let project = scene.project.display();
    let words = scene.daemon.call("run").unwrap();
    // The disk of a Mac would give the file away as `.ENV`, so there each place comes by its own name.
    let open = if cfg!(target_os = "macos") {
        format!("type=bind,source={project}/μονάδες,target=/work/μονάδες,readonly")
    } else {
        format!("type=bind,source={project},target=/work,readonly")
    };
    let closed = "type=bind,source=/dev/null,target=/work/.env,readonly";
    for mount in [open.as_str(), closed] {
        assert!(words.iter().any(|word| word == mount), "{words:?}");
    }
}

#[test]
fn a_file_that_nobody_may_make_is_put_aside_after_the_container() {
    let mut scene = scene();
    scene.spec.unreadable = vec![("**/.env".to_owned(), vec![])];
    scene.spec.writable = vec![scene.project.clone()];
    scene
        .run("echo new > ../ok; echo TOKEN=1 > ../.env")
        .unwrap_err();
    assert!(scene.project.join("ok").exists());
    assert!(!scene.project.join(".env").exists());
    scene.nothing_is_left();
}

#[test]
fn docker_finds_nothing_of_the_person() {
    let scene = scene();
    let is_clean = |what: &str| {
        let around = scene.daemon.around();
        let home = around["HOME"].clone();
        assert!(home.starts_with(scene.records.to_str().unwrap()), "{home}");
        assert_eq!(around["DOCKER_CONFIG"], home);
        assert_eq!(around["files"], "0");
        assert_eq!(around["PATH"], "/usr/bin:/bin");
        for name in ["agent", "context", "kernel"] {
            assert_eq!(around[name], "none", "{name}, {what}");
        }
    };
    // Cargo gives each test this one, so a program that gets the variables of the kernel has it.
    assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
    drop(scene.prepare(&["true"]).unwrap());
    is_clean("asked by the kernel itself");
    scene.run("true").unwrap();
    is_clean("asked by the holder");
}

/// Every way in which Docker can be missing has its own words, and nothing begins.
#[test]
fn a_missing_docker_gives_a_clear_message() {
    type Change = fn(&mut Scene);
    let cases: [(&str, Change); 9] = [
        ("is not installed", |scene| {
            scene.entry["program"] = json!("/nowhere/docker");
        }),
        ("is not running", |scene| {
            scene.entry["socket"] = json!("/nowhere/docker.sock");
        }),
        ("Cannot connect to the Docker daemon", |scene| {
            scene.daemon.say("away");
        }),
        ("does not answer within 5 seconds", |scene| {
            scene.daemon.say("hangs");
        }),
        ("is not on this computer", |scene| {
            scene.daemon.has_images(&[]);
        }),
        ("the program of Docker lies in the project", |scene| {
            let own = scene.project.join("docker");
            fs::write(&own, "").unwrap();
            scene.entry["program"] = json!(own);
        }),
        // Whoever writes the project can let the link lead to another program at any time.
        ("the program of Docker lies in the project", |scene| {
            let link = scene.project.join("docker");
            symlink(Daemon::program(), &link).unwrap();
            scene.entry["program"] = json!(link);
        }),
        ("the program of Docker lies in the project", |scene| {
            let own = scene.project.join("docker");
            fs::write(&own, "").unwrap();
            let link = scene.daemon.top().join("docker");
            symlink(&own, &link).unwrap();
            scene.entry["program"] = json!(link);
        }),
        ("the socket of Docker lies in the project", |scene| {
            let link = scene.project.join("docker.sock");
            symlink(scene.entry["socket"].as_str().unwrap(), &link).unwrap();
            scene.entry["socket"] = json!(link);
        }),
    ];
    for (words, change) in cases {
        let mut scene = scene();
        change(&mut scene);
        let error = scene.prepare(&["true"]).unwrap_err();
        assert!(error.message().contains(words), "{error}");
        assert_eq!(scene.daemon.call("run"), None);
        assert_eq!(scene.daemon.call("pull"), None);
        scene.nothing_is_left();
    }
}

#[test]
fn an_image_that_is_missing_is_named_with_the_way_to_fetch_it() {
    let scene = scene();
    scene.daemon.has_images(&[]);
    let error = scene.prepare(&["true"]).unwrap_err();
    assert_eq!(error.code(), Code::SandboxUnavailable);
    let image = scene.entry["image"].as_str().unwrap();
    assert!(
        error.message().ends_with(&format!("docker pull {image}")),
        "{error}"
    );
}

#[test]
fn a_stop_ends_the_wait_for_a_docker_that_hangs() {
    let scene = scene();
    scene.daemon.say("hangs");
    let stop = Stop::default();
    std::thread::scope(|scope| {
        let waiting = scope.spawn(|| scene.prepare_until(&["true"], &stop));
        wait_for(|| scene.daemon.call("version"));
        stop.now();
        let error = waiting.join().unwrap().unwrap_err();
        assert!(error.message().contains("was stopped"), "{error}");
    });
}

/// Starts a program that never ends, and does something when it runs.
fn while_it_runs(scene: &Scene, act: impl FnOnce(&Stop)) -> Result<Outcome> {
    let stop = Stop::default();
    std::thread::scope(|scope| {
        let running = scope.spawn(|| scene.run_until("echo here > ../runs; sleep 600", &stop));
        wait_for(|| scene.project.join("runs").exists().then_some(()));
        act(&stop);
        running.join().unwrap()
    })
}

#[test]
fn a_stop_ends_the_container() {
    let scene = scene();
    let outcome = while_it_runs(&scene, Stop::now).unwrap();
    assert_eq!(outcome.end, End::Stopped);
    scene.nothing_is_left();
}

#[test]
fn the_time_of_the_command_ends_the_container() {
    let mut scene = scene();
    // Enough for the start on a busy computer, and far less than the program takes.
    scene.spec.limits.wall = Duration::from_secs(20);
    let outcome = scene.run("echo here; sleep 600").unwrap();
    assert_eq!(outcome.end, End::Deadline);
    assert_eq!(outcome.stdout, b"here\n");
    scene.nothing_is_left();
}

#[test]
fn too_much_output_ends_the_container() {
    let mut scene = scene();
    scene.spec.limits.output_bytes = 1 << 20;
    let outcome = scene.run("head -c 100000000 /dev/zero; sleep 600").unwrap();
    assert_eq!(outcome.end, End::OutputLimit);
    assert_eq!(outcome.stdout.len(), 1 << 20);
    scene.nothing_is_left();
}

/// `docker run` is killed while the daemon still makes the container. It comes when nobody waits for it any more.
#[test]
fn a_container_that_comes_after_the_stop_is_removed_too() {
    let scene = scene();
    scene.daemon.say("late");
    let stop = Stop::default();
    std::thread::scope(|scope| {
        let running = scope.spawn(|| scene.run_until("sleep 600", &stop));
        // The call alone is not enough: `docker run` could be killed before it has said anything to the daemon.
        wait_for(|| scene.daemon.has_taken_one().then_some(()));
        stop.now();
        // The first look has ended and found nothing: the second one has begun.
        let looks = || scene.daemon.calls().into_iter();
        wait_for(|| (looks().filter(|call| call[0] == "ps").count() > 1).then_some(()));
        scene.daemon.stop_saying("late");
        assert_eq!(running.join().unwrap().unwrap().end, End::Stopped);
    });
    assert!(scene.daemon.call("rm").is_some());
    scene.nothing_is_left();
}

/// Nobody says that a container has ended when Docker did not say so, and the holder goes on until it is.
#[test]
fn a_docker_that_does_not_remove_is_an_error_and_not_an_end() {
    let mut scene = scene();
    scene.patience = Duration::from_secs(1);
    let error = while_it_runs(&scene, |stop| {
        scene.daemon.say("stubborn");
        stop.now();
    })
    .unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    assert_eq!(scene.daemon.containers(), scene.left());
    scene.daemon.stop_saying("stubborn");
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// Whoever kills the holder has not ended the container. Then the kernel removes it.
#[test]
fn a_killed_holder_leaves_no_container() {
    let scene = scene();
    let error = while_it_runs(&scene, |_| scene.daemon.kill_holder(&scene.records)).unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    scene.nothing_is_left();
}

/// The same when Docker does not remove it: that the holder is gone says nothing about the container.
#[test]
fn a_killed_holder_and_a_docker_that_does_not_remove_are_no_end() {
    let mut scene = scene();
    scene.patience = Duration::from_secs(1);
    let error = while_it_runs(&scene, |_| {
        scene.daemon.say("stubborn");
        scene.daemon.kill_holder(&scene.records);
    })
    .unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    let said = error.message();
    assert!(said.contains("nobody knows whether"), "{said}");
    assert_eq!(scene.daemon.containers(), scene.left());
    scene.daemon.stop_saying("stubborn");
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// A signal of a terminal goes to the whole group of the kernel. The holder outlives it, or nobody would remove the container.
#[test]
fn the_holder_has_a_group_of_its_own() {
    let scene = scene();
    while_it_runs(&scene, |stop| {
        let holder = Daemon::holder(&scene.records);
        assert_eq!(getpgid(Some(holder)).unwrap(), holder);
        stop.now();
    })
    .unwrap();
}

/// Kernel and holder can be killed together, for example by their name.
#[test]
fn the_next_start_removes_what_is_left() {
    let scene = scene();
    let running = scene
        .prepare(&["/bin/sh", "-c", "echo here > ../runs; sleep 600"])
        .unwrap()
        .write_down()
        .unwrap()
        .start()
        .unwrap();
    wait_for(|| scene.project.join("runs").exists().then_some(()));
    scene.daemon.kill_holder(&scene.records);
    // Nothing of the first kernel does anything any more.
    std::mem::forget(running);
    assert_eq!(scene.daemon.containers(), scene.left());
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// A name alone says nothing: only a container with the label of this home is removed.
#[test]
fn a_container_of_somebody_else_is_never_touched() {
    let scene = scene();
    let written = scene.prepare(&["true"]).unwrap().write_down().unwrap();
    let name = scene.left().pop().unwrap();
    scene
        .daemon
        .has_container(&name, "harness.home=ffffffffffffffff");
    scene.daemon.has_container("postgres", "com.example=1");
    drop(written);
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    assert_eq!(scene.daemon.containers().len(), 2);
    assert_eq!(scene.daemon.call("rm"), None);
}

/// A start that finds the record of a container whose holder still works leaves it alone.
#[test]
fn a_sweep_disturbs_no_container_that_somebody_holds() {
    let scene = scene();
    std::thread::scope(|scope| {
        let text = "echo here > ../runs; while [ ! -e ../go ]; do sleep 0.05; done; echo done";
        let running = scope.spawn(|| scene.run(text));
        wait_for(|| scene.project.join("runs").exists().then_some(()));
        assert_eq!(sweep(&scene.records), [""; 0]);
        fs::write(scene.project.join("go"), "").unwrap();
        let outcome = running.join().unwrap().unwrap();
        assert_eq!(
            (outcome.end, outcome.stdout),
            (End::Exited(0), b"done\n".to_vec())
        );
    });
}

/// A record that was cut by a loss of power belongs to a container that never began.
#[test]
fn a_record_that_is_not_whole_goes() {
    let scene = scene();
    let folder = scene.records.join("harness-0");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("record.json"), "{\"name\": \"har").unwrap();
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    assert_eq!(scene.daemon.calls(), Vec::<Vec<String>>::new());
}

/// The record of a kernel of another version: it has a member that nobody here knows.
#[test]
fn a_record_of_another_version_leads_to_its_container() {
    let scene = scene();
    let written = scene.prepare(&["true"]).unwrap().write_down().unwrap();
    let name = scene.left().pop().unwrap();
    drop(written);
    let label = format!("harness.home={HOME}");
    scene.daemon.has_container(&name, &label);
    let file = scene.records.join(&name).join("record.json");
    let mut record: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    record["since"] = json!("2027-01-01T00:00:00Z");
    record["client"]["context"] = json!(null);
    fs::write(&file, record.to_string()).unwrap();
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// It is whole, so a container may belong to it, and this version cannot say where that is. So it stays, and somebody hears its name.
#[test]
fn a_whole_record_that_nobody_can_read_stays() {
    let scene = scene();
    for (name, text) in [
        ("harness-1", r#"{"container": "x", "v": 2}"#),
        ("harness-0", "{\"na"),
    ] {
        fs::create_dir_all(scene.records.join(name)).unwrap();
        fs::write(scene.records.join(name).join("record.json"), text).unwrap();
    }
    assert_eq!(sweep(&scene.records), ["harness-1"]);
    // The one that was cut goes, and this one was looked at with it.
    wait_for(|| (!scene.left().contains(&"harness-0".to_owned())).then_some(()));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(scene.left(), ["harness-1"]);
}

/// Whoever can change the program or put another one in its place would have this computer with it.
#[test]
fn a_program_that_others_can_change_is_not_started() {
    let modes = [
        (0o755, 0o755, true),
        // As the folder for everybody, in which nobody can take away what is of somebody else.
        (0o755, 0o1777, true),
        (0o775, 0o755, false),
        (0o757, 0o755, false),
        (0o755, 0o777, false),
    ];
    for (of_file, of_folder, is_good) in modes {
        for has_link in [false, true] {
            let mut scene = scene();
            let folder = scene.daemon.top().join("tools");
            fs::create_dir(&folder).unwrap();
            let program = folder.join("docker");
            fs::copy(Daemon::program(), &program).unwrap();
            fs::set_permissions(&program, Permissions::from_mode(of_file)).unwrap();
            fs::set_permissions(&folder, Permissions::from_mode(of_folder)).unwrap();
            let link = scene.daemon.top().join("docker");
            symlink(&program, &link).unwrap();
            scene.entry["program"] = json!(if has_link { &link } else { &program });
            let answer = scene.prepare(&["true"]).map(|_| ());
            let what = format!("{of_file:o} {of_folder:o} {has_link}: {answer:?}");
            // A busy computer can take longer to look at a new program than Docker has for its answer. That is no refusal.
            let is_refused = answer.is_err_and(|error| error.message().contains("others can"));
            assert_eq!(is_refused, !is_good, "{what}");
            if is_refused {
                assert_eq!(scene.daemon.calls().len(), 0, "{what}");
            }
        }
    }
}
