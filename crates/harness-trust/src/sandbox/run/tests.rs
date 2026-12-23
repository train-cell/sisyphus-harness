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
    let folder = PrivateFolder::new().unwrap();
    let mut wall = Wall::new(Path::new("/usr/bin/sandbox-exec"), &plan, &folder).unwrap();
    wall.replace_profile(text(&folder));
    let result = run(
        &wall,
        &plan,
        &folder,
        &Stop::default(),
        None,
        Some(&stand_in()),
    );
    (result, trace.exists())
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
        let (mut child, _) = start(&wall, &argv, 1000, None).unwrap();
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
    let captured = Captured {
        streams: Mutex::default(),
        limit: 5,
        is_over: AtomicBool::new(false),
        readers: AtomicUsize::new(0),
    };
    assert!(captured.add(0, b"abc") && !captured.is_over.load(Ordering::SeqCst));
    assert!(!captured.add(1, b"defg") && captured.is_over.load(Ordering::SeqCst));
    assert_eq!(captured.copy(), [b"abc".to_vec(), b"de".to_vec()]);
}
