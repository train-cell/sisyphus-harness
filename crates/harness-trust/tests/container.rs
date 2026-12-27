//! A command in a container: what Docker is asked, and that nothing is left after every kind of end. The kill of a real kernel is in
//! `crates/harness-kernel/tests/place_kill.rs`.
//!
//! These tests send signals only to programs that they started themselves.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::daemon::{Daemon, wait_for};
use common::warden;
use harness_protocol::contracts_generated::place_generated::Place;
use harness_trust::sandbox::holder::{Running, sweep};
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

    fn starts(&self, text: &str) -> Running {
        let prepared = self.prepare(&["/bin/sh", "-c", text]).unwrap();
        prepared.write_down().unwrap().start().unwrap()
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
    // A file that the command makes belongs to this user and their group.
    let (user, group) = (nix::unistd::getuid(), nix::unistd::getgid());
    let who = ["--user".to_owned(), format!("{user}:{group}")];
    assert!(calls[2].windows(2).any(|pair| pair == who), "{calls:?}");
}

/// A caller can give a command less than the usual, and its container gets the same.
#[test]
fn a_container_has_the_limits_of_its_command() {
    let mut scene = scene();
    scene.spec.limits.open_files = 64;
    scene.spec.limits.file_bytes = 1 << 20;
    scene.run("true").unwrap();
    let words = scene.daemon.call("run").unwrap();
    for limit in ["--ulimit=nofile=64:64", "--ulimit=fsize=1048576:1048576"] {
        assert!(words.iter().any(|word| word == limit), "{words:?}");
    }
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

/// The disk is full, or the folder cannot be written. Without a record nobody would find the container again.
#[test]
fn without_a_record_nothing_starts() {
    let scene = scene();
    let prepared = scene.prepare(&["true"]).unwrap();
    let mode = |mode| fs::set_permissions(&scene.records, fs::Permissions::from_mode(mode));
    mode(0o500).unwrap();
    let error = prepared.write_down().unwrap_err();
    mode(0o700).unwrap();
    assert!(error.message().contains("cannot be written"), "{error}");
    assert_eq!(scene.daemon.call("run"), None);
    scene.nothing_is_left();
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
    // An image can ask for a volume, and that one would stay on the disk.
    let removed = scene.daemon.call("rm").unwrap();
    assert_eq!(removed[..3], ["rm", "--force", "--volumes"]);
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

/// Somebody kills `docker run`. The command did not end by itself, so there is no code of it, and nobody says one.
#[test]
fn a_docker_run_that_was_killed_is_no_end_of_the_command() {
    let scene = scene();
    let error =
        while_it_runs(&scene, |_| scene.daemon.kill_docker_run(&scene.records)).unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    scene.nothing_is_left();
}

/// The same when Docker does not remove it: that the holder is gone says nothing about the container. The error says that somebody goes on with
/// it, and that is this kernel.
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
    assert!(said.contains("within ten minutes"), "{said}");
    assert_eq!(scene.daemon.containers(), scene.left());
    scene.daemon.stop_saying("stubborn");
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// Nobody knows the end, and what the container has made until then is in the project all the same.
#[test]
fn a_file_that_nobody_may_make_is_put_aside_after_an_error_too() {
    let mut scene = scene();
    scene.patience = Duration::from_secs(1);
    scene.spec.unreadable = vec![("**/.env".to_owned(), vec![])];
    scene.spec.writable = vec![scene.project.clone()];
    let running = scene.starts("echo TOKEN=1 > ../.env; echo here > ../runs; sleep 600");
    wait_for(|| scene.project.join("runs").exists().then_some(()));
    scene.daemon.say("stubborn");
    scene.daemon.kill_holder(&scene.records);
    let error = running.wait(|| false).unwrap_err();
    let said = error.message();
    assert!(said.contains("nobody knows whether"), "{said}");
    assert!(!scene.project.join(".env").exists());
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

/// A container that runs. Its kernel and its holder were killed.
fn left_behind() -> Scene {
    let scene = scene();
    let running = scene.starts("echo here > ../runs; sleep 600");
    wait_for(|| scene.project.join("runs").exists().then_some(()));
    scene.daemon.kill_holder(&scene.records);
    // Nothing of the first kernel does anything any more.
    std::mem::forget(running);
    assert_eq!(scene.daemon.containers(), scene.left());
    scene
}

/// Kernel and holder can be killed together, for example by their name.
#[test]
fn the_next_start_removes_what_is_left() {
    let scene = left_behind();
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// The holder was killed, and the `docker run` that it has started lives on. As long as that one is there it can still ask for a container and
/// start it, however long the daemon takes. So nobody counts as gone before it has ended.
#[test]
fn a_docker_run_that_has_lost_its_holder_is_waited_for() {
    for has_kernel in [true, false] {
        let scene = scene();
        scene.daemon.say("late");
        let running = scene.starts("sleep 600");
        wait_for(|| scene.daemon.has_taken_one().then_some(()));
        scene.daemon.kill_holder(&scene.records);
        std::thread::scope(|scope| {
            if has_kernel {
                scope.spawn(|| running.wait(|| false).unwrap_err());
            } else {
                std::mem::forget(running);
                assert_eq!(sweep(&scene.records), [""; 0]);
            }
            // Longer than a container without a `docker run` may take to come.
            std::thread::sleep(Duration::from_secs(4));
            assert_eq!(scene.left().len(), 1, "{has_kernel}");
            scene.daemon.stop_saying("late");
        });
        wait_for(|| scene.left().is_empty().then_some(()));
        assert!(scene.daemon.call("rm").is_some(), "{has_kernel}");
        scene.nothing_is_left();
    }
}

/// The program was there when the command was prepared, and it is gone when it has to start. That is no code of the command.
#[test]
fn a_docker_that_is_gone_at_the_start_is_no_end_of_the_command() {
    let mut scene = scene();
    let program = scene.daemon.top().join("docker");
    symlink(Daemon::program(), &program).unwrap();
    scene.entry["program"] = json!(program);
    let written = scene.prepare(&["true"]).unwrap().write_down().unwrap();
    fs::remove_file(&program).unwrap();
    let outcome = written.start().unwrap().wait(|| false).unwrap();
    assert!(!outcome.has_begun, "{outcome:?}");
    let said = String::from_utf8(outcome.stderr).unwrap();
    assert!(said.contains("Docker does not start"), "{said}");
    scene.nothing_is_left();
}

/// Without a record the holder starts nothing. Its own failure is no code of the command either.
#[test]
fn a_holder_that_finds_no_record_is_no_end_of_the_command() {
    let scene = scene();
    let written = scene.prepare(&["true"]).unwrap().write_down().unwrap();
    fs::remove_dir_all(scene.records.join(&scene.left()[0])).unwrap();
    let error = written.start().unwrap().wait(|| false).unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    assert_eq!(scene.daemon.call("run"), None);
}

/// A record that is there and cannot be read is not one that is not there: its container may run.
#[test]
fn a_record_that_cannot_be_opened_is_kept() {
    let scene = left_behind();
    let file = scene.records.join(&scene.left()[0]).join("record.json");
    fs::set_permissions(&file, Permissions::from_mode(0o000)).unwrap();
    assert_eq!(sweep(&scene.records), scene.left());
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(scene.daemon.containers(), scene.left());
    fs::set_permissions(&file, Permissions::from_mode(0o600)).unwrap();
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// The kernel that has written the record needs no file to know its container.
#[test]
fn a_lost_record_keeps_no_container_alive() {
    let lose: [fn(&PathBuf); 2] = [
        |file| fs::set_permissions(file, Permissions::from_mode(0o000)).unwrap(),
        |file| fs::remove_file(file).unwrap(),
    ];
    for lose in lose {
        let scene = scene();
        let error = while_it_runs(&scene, |_| {
            lose(&scene.records.join(&scene.left()[0]).join("record.json"));
            scene.daemon.kill_holder(&scene.records);
        })
        .unwrap_err();
        assert_eq!(error.code(), Code::SandboxTeardown);
        scene.nothing_is_left();
    }
}

/// Somebody copies the folder of the kernel while a container runs. The records of the copy speak of a container that belongs to the first one.
#[test]
fn a_copy_of_the_records_removes_nothing() {
    let scene = left_behind();
    let name = scene.left().pop().unwrap();
    let copy = scene.daemon.top().join("copy");
    fs::create_dir_all(copy.join(&name)).unwrap();
    let record = |of: &PathBuf| of.join(&name).join("record.json");
    fs::copy(record(&scene.records), record(&copy)).unwrap();
    assert_eq!(sweep(&copy), [""; 0]);
    wait_for(|| (!copy.join(&name).exists()).then_some(()));
    assert_eq!(scene.daemon.containers(), [name.as_str()]);
    assert_eq!(scene.daemon.call("rm"), None);
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
}

/// A folder that was moved is no copy: the record is not at its old place any more. A program that moves one file after the other can leave the
/// empty folders there.
#[test]
fn records_that_were_moved_find_their_container() {
    for leaves_folders in [false, true] {
        let mut scene = left_behind();
        let moved = scene.daemon.top().join("moved");
        fs::rename(&scene.records, &moved).unwrap();
        let first = std::mem::replace(&mut scene.records, moved);
        if leaves_folders {
            fs::create_dir_all(first.join(&scene.left()[0]).join("home")).unwrap();
        }
        assert_eq!(sweep(&scene.records), [""; 0]);
        wait_for(|| scene.left().is_empty().then_some(()));
        scene.nothing_is_left();
    }
}

/// Whoever moves a folder to a bigger disk often leaves a link at its old place. That leads to this same record, and to no first one. A Mac
/// also has a second name for each folder of its disk.
#[test]
fn one_folder_with_two_names_is_no_copy() {
    let mut scene = left_behind();
    let moved = scene.daemon.top().join("moved");
    fs::rename(&scene.records, &moved).unwrap();
    symlink(&moved, &scene.records).unwrap();
    scene.records = moved;
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
    if cfg!(target_os = "macos") {
        let scene = left_behind();
        let own = scene.records.strip_prefix("/").unwrap();
        let other_name = PathBuf::from("/System/Volumes/Data").join(own);
        assert_ne!(other_name.canonicalize().unwrap(), scene.records);
        assert_eq!(sweep(&other_name), [""; 0]);
        wait_for(|| scene.left().is_empty().then_some(()));
        scene.nothing_is_left();
    }
}

/// The place of the first record is there and nobody may look into it, so nobody can tell whether this one is a copy. Then nothing is touched, and
/// the caller is told the name.
#[test]
fn a_record_whose_first_place_is_closed_is_left_alone() {
    let scene = left_behind();
    let name = scene.left().pop().unwrap();
    let copy = scene.daemon.top().join("copy");
    fs::create_dir_all(copy.join(&name)).unwrap();
    let record = |of: &PathBuf| of.join(&name).join("record.json");
    fs::copy(record(&scene.records), record(&copy)).unwrap();
    let mode = |mode| fs::set_permissions(&scene.records, Permissions::from_mode(mode)).unwrap();
    mode(0o000);
    assert_eq!(sweep(&copy), std::slice::from_ref(&name));
    std::thread::sleep(Duration::from_secs(1));
    mode(0o700);
    assert_eq!(scene.daemon.call("rm"), None);
    assert!(record(&copy).exists());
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
        // It works beside, so a wrong one needs a moment to ask Docker.
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(scene.daemon.call("ps"), None);
        assert_eq!(scene.daemon.containers().len(), 1);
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

/// It is whole and one byte longer than anything that this version reads, so it was not cut by a loss of power. With one byte less it counts.
#[test]
fn a_record_that_is_too_long_stays() {
    let scene = left_behind();
    let file = scene.records.join(&scene.left()[0]).join("record.json");
    let mut record: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    record["words"] = json!("");
    let rest = (4 << 20) - record.to_string().len();
    let mut write = |length| {
        record["words"] = json!("x".repeat(length));
        fs::write(&file, record.to_string()).unwrap();
    };
    write(rest + 1);
    assert_eq!(fs::metadata(&file).unwrap().len(), (4 << 20) + 1);
    assert_eq!(sweep(&scene.records), scene.left());
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(scene.daemon.containers(), scene.left());
    write(rest);
    assert_eq!(sweep(&scene.records), [""; 0]);
    wait_for(|| scene.left().is_empty().then_some(()));
    scene.nothing_is_left();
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
