//! What refuses to run, what is noticed before the command begins, and what is counted.

use super::*;
use crate::sandbox::{Sandbox, SandboxSpec};
use std::path::{Path, PathBuf};

/// A run that would leave a trace, and the folder to look for it.
fn case() -> (tempfile::TempDir, SandboxSpec, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().canonicalize().unwrap();
    let mut spec = SandboxSpec::new(
        vec!["/usr/bin/touch".to_owned(), "started".to_owned()],
        &project,
    );
    spec.writable = vec![project.clone()];
    (folder, spec, project.join("started"))
}

/// It ends at once and watches over nothing. The checks before it refuse first in these tests, and
/// `without_a_warden_nothing_runs` shows that it is never enough.
fn stand_in() -> Warden {
    Warden::at(Path::new("/usr/bin/true"))
}

fn refused_with(program: &str) -> TrustError {
    let (_folder, spec, trace) = case();
    let sandbox = Sandbox {
        closed: Vec::new(),
        program: PathBuf::from(program),
        warden: stand_in(),
    };
    let error = sandbox.run(&spec, &Stop::default()).unwrap_err();
    assert!(!trace.exists(), "{program}");
    error
}

#[test]
fn without_a_working_sandbox_nothing_runs() {
    for program in [
        "/no/such/sandbox",
        "/usr/bin/false",
        "/usr/bin/true",
        "/bin/echo",
        "/private/etc/hosts",
    ] {
        assert_eq!(
            refused_with(program).code(),
            Code::SandboxUnavailable,
            "{program}"
        );
    }
}

#[test]
fn without_a_warden_nothing_runs() {
    for program in ["/usr/bin/true", "/usr/bin/false", "/no/such/program"] {
        let (_folder, spec, trace) = case();
        let sandbox = Sandbox::of_this_machine(Warden::at(Path::new(program))).unwrap();
        let error = sandbox.run(&spec, &Stop::default()).unwrap_err();
        assert_eq!(error.code(), Code::SandboxUnavailable, "{program}");
        assert!(error.message().contains("warden"), "{program}: {error}");
        assert!(!trace.exists(), "{program}");
    }
}

/// The same run with a profile that this crate would never write.
fn run_behind(text: impl Fn(&PrivateFolder) -> String) -> (Result<Outcome>, bool) {
    let (_folder, spec, trace) = case();
    let plan = Plan::new(&spec, &[]).unwrap();
    let folder = Arc::new(PrivateFolder::new().unwrap());
    let mut wall = Wall::new(Path::new("/usr/bin/sandbox-exec"), &plan, &folder).unwrap();
    wall.replace_profile(text(&folder));
    let stop = Stop::default();
    let prepared = Prepared::new(plan, wall, folder, &stop, Some(&stand_in()));
    (
        prepared.and_then(|prepared| prepared.run(&stop)),
        trace.exists(),
    )
}

#[test]
fn a_wall_with_a_hole_is_noticed_before_the_command_runs() {
    let open = "(version 1)(allow default)".to_owned();
    let (result, started) = run_behind(|_| open.clone());
    let error = result.unwrap_err();
    assert_eq!((error.code(), started), (Code::SandboxUnavailable, false));
    assert!(error.message().contains("does not hold"), "{error}");

    // It hides the file, but its programs look like free ones, so nobody could stop their children.
    let (result, started) = run_behind(|folder| {
        format!(
            "{open}(deny file-read* (literal \"{}\"))",
            folder.canary().display()
        )
    });
    let error = result.unwrap_err();
    assert_eq!((error.code(), started), (Code::SandboxUnavailable, false));
    assert!(error.message().contains("counted"), "{error}");

    let (result, started) = run_behind(|_| "(version 1)(this is no profile".to_owned());
    assert_eq!(
        (result.unwrap_err().code(), started),
        (Code::SandboxUnavailable, false)
    );
}

/// Waits for the end of the kernel at the pipe, like a warden. Opened only for reading, the pipe would keep it waiting for ever when this
/// test has let go of it already.
const WATCHES: &str = "exec 3<>\"$2/life\" 4<\"$2/life\" 3>&-; read -r _ <&4";

/// A program of a test in place of one of the system. `$2` is the folder of the run when it stands in for the warden.
fn stand_in_with(folder: &tempfile::TempDir, name: &str, text: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let place = folder.path().join(name);
    std::fs::write(&place, format!("#!/bin/sh\n{text}\n")).unwrap();
    std::fs::set_permissions(&place, std::fs::Permissions::from_mode(0o700)).unwrap();
    place
}

/// A stop from another thread, a moment after the run was asked for. The answer has to come long before the limits of the start.
fn stopped_soon(sandbox: &Sandbox, spec: &SandboxSpec) -> Outcome {
    let stop = Stop::default();
    let began = Instant::now();
    let outcome = thread::scope(|scope| {
        scope.spawn(|| {
            thread::sleep(Duration::from_millis(600));
            stop.now();
        });
        sandbox.run(spec, &stop)
    });
    assert!(began.elapsed() < CHECK / 2, "{:?}", began.elapsed());
    outcome.unwrap()
}

/// The check of the wall and the start of the warden may each take half a minute on a busy machine. Whoever stops the command does not
/// wait for them, and nothing begins.
#[test]
fn a_stop_counts_while_the_run_is_made_ready() {
    let programs = tempfile::tempdir().unwrap();
    let mute = stand_in_with(&programs, "mute", "exec /bin/sleep 40");
    // It never says that it is ready.
    let late = stand_in_with(&programs, "late", WATCHES);
    let system = Path::new("/usr/bin/sandbox-exec");
    for (what, program, warden) in [
        ("the check", mute.as_path(), late.as_path()),
        ("the warden", system, late.as_path()),
    ] {
        let (_folder, spec, trace) = case();
        let sandbox = Sandbox {
            closed: Vec::new(),
            program: program.to_path_buf(),
            warden: Warden::at(warden),
        };
        let outcome = stopped_soon(&sandbox, &spec);
        assert_eq!(
            (outcome.end, outcome.duration),
            (End::Stopped, Duration::ZERO)
        );
        assert!(!trace.exists(), "{what}");
    }
}

/// The run itself is an error here, because its warden is gone. What the command has brought is put aside and named all the same.
#[test]
fn an_error_of_a_run_does_not_hide_what_the_command_has_brought() {
    let programs = tempfile::tempdir().unwrap();
    let (folder, mut spec, _) = case();
    // It ends when the command has done its work, or after a minute.
    let text = format!(
        "touch \"$2/ready\"; i=0; until [ -e '{}/a/CLAUDE.md' ] || [ $i = 600 ]; do sleep 0.1; i=$((i+1)); done",
        folder.path().display()
    );
    let sandbox = Sandbox {
        closed: Vec::new(),
        program: PathBuf::from("/usr/bin/sandbox-exec"),
        warden: Warden::at(&stand_in_with(&programs, "short", &text)),
    };
    spec.unwritable = vec![("**/CLAUDE.md".to_owned(), Vec::new())];
    let text =
        "mkdir \"$TMPDIR/a\"; echo x > \"$TMPDIR/a/CLAUDE.md\"; mv \"$TMPDIR/a\" a; exec sleep 30";
    spec.argv = ["/bin/sh", "-c", text].map(str::to_owned).to_vec();
    let error = sandbox.run(&spec, &Stop::default()).unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown);
    assert!(!folder.path().join("a/CLAUDE.md").exists());
    assert!(folder.path().join("a/CLAUDE.md.put-aside").exists());
    assert!(error.message().contains("a/CLAUDE.md"), "{error}");
}

/// What was checked is what runs: the same wall, the same folder and the same warden. So the check stands once before a command.
#[test]
fn a_run_that_is_ready_is_not_checked_again() {
    let programs = tempfile::tempdir().unwrap();
    let count = programs.path().join("count");
    let text = format!(
        "echo x >> '{}'; exec /usr/bin/sandbox-exec \"$@\"",
        count.display()
    );
    let counting = stand_in_with(&programs, "counting", &text);
    let ready = format!("touch \"$2/ready\"; {WATCHES}");
    let sandbox = Sandbox {
        closed: Vec::new(),
        program: counting,
        warden: Warden::at(&stand_in_with(&programs, "ready", &ready)),
    };
    let starts = || {
        std::fs::read_to_string(&count)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let (_folder, spec, trace) = case();
    let prepared = sandbox.prepare(&spec, &Stop::default()).unwrap();
    assert_eq!((starts(), trace.exists()), (1, false));
    let outcome = prepared.run(&Stop::default()).unwrap();
    assert_eq!(
        (outcome.end, starts(), trace.exists()),
        (End::Exited(0), 2, true)
    );
    // One that is stopped, or that nobody runs, starts nothing and leaves nothing. A kernel that begins elsewhere on this computer can
    // look at the folder at this moment, because the stand-in for the warden does not hold it. Then it stays until the next look, so one
    // of several has to go at once.
    let (_folder, spec, trace) = case();
    let is_gone = |_| {
        let prepared = sandbox.prepare(&spec, &Stop::default()).unwrap();
        let top = prepared.top().unwrap();
        assert!(top.exists());
        drop(prepared);
        !top.exists()
    };
    assert!((0..5).any(is_gone));
    let before = starts();
    let stop = Stop::default();
    let prepared = sandbox.prepare(&spec, &stop).unwrap();
    stop.now();
    assert_eq!(prepared.run(&stop).unwrap().end, End::Stopped);
    assert_eq!((starts(), trace.exists()), (before + 1, false));
    let outcome = sandbox.prepare(&spec, &stop).unwrap().run(&stop).unwrap();
    assert_eq!((outcome.end, starts()), (End::Stopped, before + 1));
}

/// The kernel was killed just after it had started a command, and the command comes to its sandbox when the warden has
/// looked already.
#[test]
fn a_command_that_comes_after_the_warden_does_not_begin() {
    let (_folder, spec, trace) = case();
    let plan = Plan::new(&spec, &[]).unwrap();
    let folder = PrivateFolder::new().unwrap();
    let wall = Wall::new(Path::new("/usr/bin/sandbox-exec"), &plan, &folder).unwrap();
    let begin = || {
        let argv = with_quotas(&folder, &plan.limits, 1000, &plan.argv);
        let (mut child, _) = start(&wall, &argv, Captured::up_to(1000), None, None).unwrap();
        child.wait().unwrap().code()
    };
    std::fs::remove_file(folder.go()).unwrap();
    assert_eq!((begin(), trace.exists()), (Some(126), false));
    std::fs::write(folder.go(), "").unwrap();
    assert_eq!((begin(), trace.exists()), (Some(0), true));
}

/// "Nobody is left" would be a lie: without its folder nobody can say who belongs to the run. It is an error at once, and not after
/// the time for clearing up.
#[test]
fn programs_are_not_counted_without_the_folder() {
    let folder = PrivateFolder::new().unwrap();
    assert_eq!(still_there(&folder).unwrap(), 0);
    std::fs::remove_file(folder.canary()).unwrap();
    let began = Instant::now();
    let error = still_there(&folder).unwrap_err();
    assert_eq!(
        (error.code(), error.message()),
        (Code::SandboxTeardown, LOST)
    );
    assert!(began.elapsed() < TEARDOWN);
}

#[test]
fn the_output_stops_at_its_limit() {
    let captured = Captured::up_to(5);
    assert!(captured.add(0, b"abc") && !captured.is_over());
    assert!(!captured.add(1, b"defg") && captured.is_over());
    assert_eq!(captured.copy(), [b"abc".to_vec(), b"de".to_vec()]);
}
