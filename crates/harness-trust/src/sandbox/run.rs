//! Starts a command behind its wall, watches it, and ends it with everything that it started.

use super::folder::{PrivateFolder, SIGN};
use super::members::{self, Look, Looks};
use super::plan::Plan;
use super::talk::{self, Talk};
use super::wall::{Wall, unavailable};
use super::warden::{Warden, Watched};
use super::{Limits, bridge};
use crate::error::{Code, Result, TrustError, io_error};
use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use std::io::{Read, Write};
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// Looks whether the run may still begin (`warden::end_run`), sets the quotas that the system keeps for each process, then
/// becomes the command. A process can lower them and never raise them. The number of processes may already be limited more
/// strictly, so only that line may fail.
const QUOTAS: &str = r#"[ -e "$1" ] || exit 126
shift
ulimit -c 0 && ulimit -t "$1" && ulimit -f "$2" && ulimit -n "$3" || exit 126
ulimit -u "$4" 2>/dev/null
shift 4
exec "$@""#;
/// The first check of the wall may take this long on a busy machine.
const CHECK: Duration = Duration::from_secs(30);
/// After this time a process that does not die is reported.
const TEARDOWN: Duration = Duration::from_secs(15);
const PAUSE: Duration = Duration::from_millis(10);

/// Why a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// The code of the command itself. 126 and 127 say that it could not start.
    Exited(i32),
    /// The number of a signal, for example when a quota was used up.
    Signal(i32),
    Deadline,
    OutputLimit,
    /// Someone called `Stop::now`.
    Stopped,
}

/// What came out of a run. No process of it is left.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub end: End,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Processes that were still there when the command had ended by itself. They were stopped.
    pub left_behind: usize,
    pub duration: Duration,
}

/// Ends a run from another thread (`trust.kill_sandbox`).
#[derive(Debug, Clone, Default)]
pub struct Stop(Arc<AtomicBool>);

impl Stop {
    pub fn now(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    #[must_use]
    pub fn is_set(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// The output of a run, up to its limit.
#[derive(Debug)]
struct Captured {
    streams: Mutex<[Vec<u8>; 2]>,
    limit: usize,
    is_over: AtomicBool,
    readers: AtomicUsize,
}

impl Captured {
    /// Keeps what fits. False when the limit is reached.
    fn add(&self, stream: usize, bytes: &[u8]) -> bool {
        let mut streams = self.streams.lock().unwrap_or_else(PoisonError::into_inner);
        let used = streams[0].len() + streams[1].len();
        let fits = bytes.len().min(self.limit.saturating_sub(used));
        streams[stream].extend_from_slice(&bytes[..fits]);
        if fits < bytes.len() {
            self.is_over.store(true, Ordering::SeqCst);
        }
        fits == bytes.len()
    }

    fn copy(&self) -> [Vec<u8>; 2] {
        self.streams
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn read(self: &Arc<Self>, stream: usize, mut from: impl Read + Send + 'static) {
        let own = Arc::clone(self);
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            // A failed read ends like a closed stream: there is nobody left to write.
            while let Ok(count @ 1..) = from.read(&mut buffer) {
                if !own.add(stream, &buffer[..count]) {
                    break;
                }
            }
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Reads the output of a program that somebody talks with. Its words go to them and are not kept here.
    fn pass_on(self: &Arc<Self>, talk: &Talk, mut from: impl Read + Send + 'static) {
        let (own, talk) = (Arc::clone(self), talk.clone());
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            while let Ok(count @ 1..) = from.read(&mut buffer) {
                if !talk.keep(&buffer[..count]) {
                    own.is_over.store(true, Ordering::SeqCst);
                    break;
                }
            }
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Keeps the first part of the complaints of such a program. It may run for hours, so the rest is forgotten.
    fn read_first(self: &Arc<Self>, stream: usize, mut from: impl Read + Send + 'static) {
        let own = Arc::clone(self);
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut first = Vec::new();
            let room = u64::try_from(own.limit).unwrap_or(u64::MAX);
            // intentionally ignored: a failed read ends like a closed stream.
            let _ = from.by_ref().take(room).read_to_end(&mut first);
            own.add(stream, &first);
            talk::drain(from);
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Waits until both streams have ended. Every process of the run is gone by now, so what is left in the pipes is read
    /// at once. Another program that was started at the same moment can hold a copy of a pipe, and nobody waits for that.
    fn finish(&self) -> [Vec<u8>; 2] {
        let start = Instant::now();
        while self.readers.load(Ordering::SeqCst) > 0 && start.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(1));
        }
        self.copy()
    }
}

/// The words before the command that set its quotas.
fn with_quotas(
    folder: &PrivateFolder,
    limits: &Limits,
    processes: usize,
    argv: &[String],
) -> Vec<String> {
    let first = [
        folder.go().to_string_lossy().into_owned(),
        limits.cpu_seconds.to_string(),
        // Shells count in 512 or in 1024 bytes. So it is the limit or half of it, and never more.
        (limits.file_bytes / 1024).to_string(),
        limits.open_files.to_string(),
        (processes + limits.processes as usize).to_string(),
    ];
    let start = ["/bin/sh", "-c", QUOTAS, "sh"].map(str::to_owned);
    start
        .into_iter()
        .chain(first)
        .chain(argv.iter().cloned())
        .collect()
}

fn start(
    wall: &Wall,
    argv: &[String],
    limit: usize,
    talk: Option<&Talk>,
) -> Result<(Child, Arc<Captured>)> {
    let mut ready = wall.command(argv.iter().map(String::as_str))?;
    ready
        .command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = ready.command.spawn().map_err(|error| {
        io_error(
            Code::SandboxUnavailable,
            "the sandbox does not start",
            &error,
        )
    })?;
    let captured = Arc::new(Captured {
        streams: Mutex::default(),
        limit,
        is_over: AtomicBool::new(false),
        readers: AtomicUsize::new(0),
    });
    if let Some(stream) = child.stdout.take() {
        match talk {
            Some(talk) => captured.pass_on(talk, stream),
            None => captured.read(0, stream),
        }
    }
    if let Some(stream) = child.stderr.take() {
        match talk {
            Some(_) => captured.read_first(1, stream),
            None => captured.read(1, stream),
        }
    }
    Ok((child, captured))
}

/// Shows that this very wall holds before the command runs: a program behind it reads its own file and not the one beside
/// it, and the system names it as part of this run. Nothing else is started when one of the three is not so.
fn check(wall: &Wall, folder: &PrivateFolder, limits: &Limits, processes: usize) -> Result<()> {
    let name = |path: std::path::PathBuf| path.to_string_lossy().into_owned();
    let argv = [
        "/bin/cat".to_owned(),
        name(folder.sign()),
        name(folder.canary()),
        "-".to_owned(),
    ];
    let argv = with_quotas(folder, limits, processes, &argv);
    let (mut child, captured) = start(wall, &argv, 4096, None)?;
    let deadline = Instant::now() + CHECK;
    // Either it complains about the second file, or it printed it.
    let has_answer = || {
        let [seen, complaint] = captured.copy();
        seen.len() > SIGN.len() || (!seen.is_empty() && !complaint.is_empty())
    };
    while !has_answer() && Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
        thread::sleep(Duration::from_millis(1));
    }
    let group = Pid::from_raw(child.id().cast_signed());
    let is_counted = !cfg!(target_os = "macos") || members::is_member(group, folder);
    drop(child.stdin.take());
    let mut ended = None;
    while ended.is_none() && Instant::now() < deadline {
        ended = child.try_wait().ok().flatten();
        thread::sleep(Duration::from_millis(1));
    }
    if ended.is_none() {
        end_all(&mut child, folder)?;
        return Err(unavailable("the sandbox does not answer"));
    }
    let [seen, complaint] = captured.finish();
    if seen.is_empty() {
        let complaint: String = String::from_utf8_lossy(&complaint)
            .chars()
            .take(300)
            .collect();
        let how = ended.map_or_else(String::new, |status| status.to_string());
        return Err(unavailable(&format!(
            "the sandbox does not start a program ({how}): {}",
            complaint.trim()
        )));
    }
    if seen != SIGN.as_bytes() || ended.is_some_and(|status| status.success()) {
        return Err(unavailable(
            "the sandbox does not hold: a file outside could be read",
        ));
    }
    if !is_counted {
        return Err(unavailable("the programs of the sandbox cannot be counted"));
    }
    Ok(())
}

/// Runs the command with a warden beside it. After an error the warden looks for what may be left: only an outcome says that
/// nothing is.
pub(super) fn run(
    wall: &Wall,
    plan: &Plan,
    folder: &PrivateFolder,
    stop: &Stop,
    talk: Option<&Talk>,
    warden: Option<&Warden>,
) -> Result<Outcome> {
    let mut watched = warden.map(|warden| warden.start(folder)).transpose()?;
    let outcome = run_watched(wall, plan, folder, stop, talk, watched.as_mut())?;
    if let Some(watched) = watched {
        watched.dismiss();
    }
    Ok(outcome)
}

fn run_watched(
    wall: &Wall,
    plan: &Plan,
    folder: &PrivateFolder,
    stop: &Stop,
    talk: Option<&Talk>,
    mut warden: Option<&mut Watched<'_>>,
) -> Result<Outcome> {
    let processes = members::of_user()?.len();
    check(wall, folder, &plan.limits, processes)?;
    if let Some(warden) = &mut warden {
        warden.wait_until_ready()?;
    }
    let begin = Instant::now();
    if stop.is_set() {
        return Ok(Outcome {
            end: End::Stopped,
            stdout: Vec::new(),
            stderr: Vec::new(),
            left_behind: 0,
            duration: Duration::ZERO,
        });
    }
    // On Linux there is no way to the loopback of the machine, so two small relays carry the port of the proxy.
    let relay = match plan.proxy_port {
        Some(port) if cfg!(target_os = "linux") => Some(bridge::Outside::start(
            &folder.inside().join("proxy"),
            port,
        )?),
        _ => None,
    };
    let argv = match (&relay, plan.proxy_port) {
        (Some(_), Some(port)) => bridge::inside_command(folder.inside(), port, &plan.argv)?,
        _ => plan.argv.clone(),
    };
    let (mut child, captured) = start(
        wall,
        &with_quotas(folder, &plan.limits, processes, &argv),
        plan.limits.output_bytes,
        talk,
    )?;
    match (child.stdin.take(), talk) {
        (Some(to), Some(talk)) => talk.feed(to),
        (Some(mut to), None) => {
            let input = plan.input.clone();
            thread::spawn(move || {
                // intentionally ignored: a command that does not read its input closes it, and that is its choice.
                let _ = to.write_all(&input);
            });
        }
        (None, _) => {}
    }
    let mut has_warden = true;
    let (status, why) = watch(&mut child, &captured, plan.limits.wall, || {
        has_warden = warden.as_mut().is_none_or(|warden| warden.is_there());
        stop.is_set() || !has_warden
    });
    let mut left_behind = 0;
    if status.is_none() {
        ask_to_end(&mut child, folder, plan.limits.grace);
    } else {
        left_behind = still_there(folder)?;
        if left_behind > 0 {
            ask_to_end(&mut child, folder, plan.limits.grace);
        }
    }
    let status = end_all(&mut child, folder)?.or(status);
    if !has_warden {
        return Err(teardown(
            "the warden of the sandbox ended, so the command was stopped",
        ));
    }
    let [stdout, stderr] = captured.finish();
    let over = captured
        .is_over
        .load(Ordering::SeqCst)
        .then_some(End::OutputLimit);
    let end = why
        .or(over)
        .or(status.map(of_status))
        .unwrap_or(End::Deadline);
    Ok(Outcome {
        end,
        stdout,
        stderr,
        left_behind,
        duration: begin.elapsed(),
    })
}

fn of_status(status: ExitStatus) -> End {
    match (status.code(), status.signal()) {
        (Some(code), _) => End::Exited(code),
        (None, signal) => End::Signal(signal.unwrap_or(0)),
    }
}

/// Waits for the command, its deadline, its limit or a stop.
fn watch(
    child: &mut Child,
    captured: &Captured,
    wall: Duration,
    mut is_stopped: impl FnMut() -> bool,
) -> (Option<ExitStatus>, Option<End>) {
    let deadline = Instant::now() + wall;
    let mut pause = Duration::from_millis(1);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return (Some(status), None);
        }
        let why = if is_stopped() {
            Some(End::Stopped)
        } else if captured.is_over.load(Ordering::SeqCst) {
            Some(End::OutputLimit)
        } else if Instant::now() >= deadline {
            Some(End::Deadline)
        } else {
            None
        };
        if why.is_some() {
            return (None, why);
        }
        thread::sleep(pause);
        pause = (pause * 2).min(PAUSE);
    }
}

/// How many processes of the run are there, after the command itself has ended.
fn still_there(folder: &PrivateFolder) -> Result<usize> {
    let start = Instant::now();
    let mut looks = Looks::new(folder);
    loop {
        match looks.look(None)? {
            Look::Found(count) => return Ok(count),
            Look::Nobody => return Ok(0),
            Look::Lost => return Err(teardown(LOST)),
            Look::Unsure if start.elapsed() > TEARDOWN => {
                return Err(teardown("the processes of the sandbox cannot be counted"));
            }
            Look::Unsure => {}
        }
    }
}

/// Sends a signal to the group, as long as the command itself was not collected, and to every process that left it. The number
/// of a group is free for others after its command was collected, so then only checked processes get the signal.
fn send(child: &mut Child, looks: &mut Looks<'_>, signal: Signal) -> Result<Look> {
    if matches!(child.try_wait(), Ok(None)) {
        // intentionally ignored: a group that has just ended needs no signal.
        let _ = killpg(Pid::from_raw(child.id().cast_signed()), signal);
    }
    looks.look(Some(signal))
}

const LOST: &str = "the folder of the sandbox was changed from outside, so its processes cannot be told from others";

fn teardown(message: &str) -> TrustError {
    TrustError::new(Code::SandboxTeardown, message)
}

/// SIGTERM, and time to end. What does not work here is found by `end_all`.
fn ask_to_end(child: &mut Child, folder: &PrivateFolder, grace: Duration) {
    let deadline = Instant::now() + grace;
    let mut looks = Looks::new(folder);
    let mut left = send(child, &mut looks, Signal::SIGTERM);
    while !matches!(left, Ok(Look::Nobody | Look::Lost) | Err(_)) && Instant::now() < deadline {
        thread::sleep(PAUSE);
        left = looks.look(None);
    }
}

/// SIGKILL until a look finds nobody for sure. A process can make a child between a look and its end, so what was found is
/// never the end.
fn end_all(child: &mut Child, folder: &PrivateFolder) -> Result<Option<ExitStatus>> {
    let start = Instant::now();
    let mut looks = Looks::new(folder);
    let mut status = None;
    loop {
        let look = send(child, &mut looks, Signal::SIGKILL)?;
        if let Ok(Some(ended)) = child.try_wait() {
            status = Some(ended);
        }
        match look {
            Look::Nobody if status.is_some() => return Ok(status),
            // The command itself has ended, and whom it left behind nobody can say any more.
            Look::Lost if status.is_some() => return Err(teardown(LOST)),
            _ => {}
        }
        if start.elapsed() > TEARDOWN {
            return Err(teardown("processes of the sandbox are still running"));
        }
        // Without a pause: only so a program that changes its process all the time is caught.
        thread::yield_now();
    }
}

#[cfg(all(test, target_os = "macos"))]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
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
}
