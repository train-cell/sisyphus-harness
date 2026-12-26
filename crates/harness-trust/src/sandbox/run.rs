//! Starts a command behind its wall, watches it, and ends it with everything that it started.

mod captured;

use super::courier::Line;
use super::folder::{PrivateFolder, SIGN};
use super::members::{self, Look, Looks};
use super::plan::Plan;
use super::talk::Talk;
use super::wall::{Wall, unavailable};
use super::warden::{Warden, Watched};
use super::{Limits, bridge};
use crate::error::{Code, Result, TrustError, io_error};
use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use std::io::Write;
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

pub(super) use captured::Captured;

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
    /// False when it is sure that nothing of the command has run, and then `stderr` says why. What the command itself writes never counts here.
    pub has_begun: bool,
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

/// Shows what a command writes while it runs, for a job that outlives its request (`Prepared::run_live`). Nothing is shown before
/// the command has started. A `Live` is for one run; the first run that it is given to keeps it.
#[derive(Debug, Clone, Default)]
pub struct Live(Arc<OnceLock<Arc<Captured>>>);

impl Live {
    /// The command itself has been started. All that comes before can only refuse it.
    #[must_use]
    pub fn has_started(&self) -> bool {
        self.0.get().is_some()
    }

    /// What the command has written after the first `skip` bytes. Its complaints stand between the rest, in the order in which they came:
    /// a command that is shown has one pipe for both, and its `Outcome::stderr` is empty.
    #[must_use]
    pub fn output(&self, skip: usize) -> Vec<u8> {
        self.0
            .get()
            .map_or_else(Vec::new, |captured| captured.stream_from(0, skip))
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
    captured: Captured,
    talk: Option<&Talk>,
    live: Option<&Live>,
) -> Result<(Child, Arc<Captured>)> {
    let refused = |error: std::io::Error| {
        io_error(
            Code::SandboxUnavailable,
            "the sandbox does not start",
            &error,
        )
    };
    let mut ready = wall.command(argv.iter().map(String::as_str))?;
    ready
        .command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut both = None;
    if live.is_some() {
        let (from, to) = std::io::pipe().map_err(refused)?;
        ready.command.stdout(to.try_clone().map_err(refused)?);
        ready.command.stderr(to);
        both = Some(from);
    }
    let mut child = ready.command.spawn().map_err(refused)?;
    // The ends for writing go with it. While one of them is open here, the pipe of both streams never ends.
    drop(ready);
    let captured = Arc::new(captured);
    if let Some(stream) = both {
        captured.read(0, stream);
    }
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
/// it, and the system names it as part of this run. Nothing else is started when one of the three is not so. False when a stop came first.
fn check(
    wall: &Wall,
    folder: &PrivateFolder,
    limits: &Limits,
    processes: usize,
    stop: &Stop,
) -> Result<bool> {
    let name = |path: std::path::PathBuf| path.to_string_lossy().into_owned();
    let argv = [
        "/bin/cat".to_owned(),
        name(folder.sign()),
        name(folder.canary()),
        "-".to_owned(),
    ];
    let argv = with_quotas(folder, limits, processes, &argv);
    let (mut child, captured) = start(wall, &argv, Captured::up_to(4096), None, None)?;
    let deadline = Instant::now() + CHECK;
    // Either it complains about the second file, or it printed it.
    let has_answer = || {
        let [seen, complaint] = captured.copy();
        seen.len() > SIGN.len() || (!seen.is_empty() && !complaint.is_empty())
    };
    let goes_on = || !stop.is_set() && Instant::now() < deadline;
    while !has_answer() && goes_on() && matches!(child.try_wait(), Ok(None)) {
        thread::sleep(Duration::from_millis(1));
    }
    let group = Pid::from_raw(child.id().cast_signed());
    let is_counted = !cfg!(target_os = "macos") || members::is_member(group, folder);
    drop(child.stdin.take());
    let mut ended = None;
    while ended.is_none() && goes_on() {
        ended = child.try_wait().ok().flatten();
        thread::sleep(Duration::from_millis(1));
    }
    if ended.is_none() {
        end_all(&mut child, folder)?;
    }
    if stop.is_set() {
        return Ok(false);
    }
    if ended.is_none() {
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
    Ok(true)
}

/// A command that nothing refuses any more: its wall was checked and its warden is ready. It has not begun. Dropped, it leaves nothing.
///
/// The check stands once before each command. It is about a wall, a folder and a warden, and the command gets these very three, so a
/// second check could say nothing new. A caller that has to write something down before the command begins does so in between.
#[derive(Debug)]
pub struct Prepared {
    /// Nothing when a stop came first.
    ready: Option<Ready>,
}

#[derive(Debug)]
struct Ready {
    plan: Plan,
    wall: Wall,
    /// It goes before the folder, which it needs.
    warden: Option<Watched>,
    folder: Arc<PrivateFolder>,
}

impl Prepared {
    pub(super) fn new(
        plan: Plan,
        wall: Wall,
        folder: Arc<PrivateFolder>,
        stop: &Stop,
        warden: Option<&Warden>,
    ) -> Result<Self> {
        if stop.is_set() {
            return Ok(Self { ready: None });
        }
        let mut warden = warden.map(|warden| warden.start(&folder)).transpose()?;
        let processes = members::of_user()?.len();
        let is_ready = check(&wall, &folder, &plan.limits, processes, stop)?
            && match &mut warden {
                Some(warden) => warden.wait_until_ready(stop)?,
                None => true,
            };
        let mut prepared = Self {
            ready: Some(Ready {
                plan,
                wall,
                warden,
                folder,
            }),
        };
        if !is_ready {
            prepared.leave();
        }
        Ok(prepared)
    }

    /// Runs the command. After an error the warden looks for what may be left: only an outcome says that nothing is.
    pub fn run(self, stop: &Stop) -> Result<Outcome> {
        self.run_with(&mut || stop.is_set(), None, None)
    }

    /// The same, and `live` shows what the command writes while it runs (a job).
    pub fn run_live(self, stop: &Stop, live: &Live) -> Result<Outcome> {
        self.run_with(&mut || stop.is_set(), None, Some(live))
    }

    /// The same for a program that somebody talks with (`Sandbox::talk`).
    pub(super) fn talk(self, stop: &Stop, talk: &Talk) -> Result<Outcome> {
        self.run_with(&mut || stop.is_set(), Some(talk), None)
    }

    /// The same, and whoever asks for it has more than one reason to end it.
    pub(super) fn run_until(self, is_stopped: &mut dyn FnMut() -> bool) -> Result<Outcome> {
        self.run_with(is_stopped, None, None)
    }

    fn run_with(
        mut self,
        is_stopped: &mut dyn FnMut() -> bool,
        talk: Option<&Talk>,
        live: Option<&Live>,
    ) -> Result<Outcome> {
        if is_stopped() {
            self.leave();
        }
        let Some(mut ready) = self.ready.take() else {
            return Ok(Outcome {
                end: End::Stopped,
                stdout: Vec::new(),
                stderr: Vec::new(),
                left_behind: 0,
                has_begun: false,
                duration: Duration::ZERO,
            });
        };
        let outcome = run_watched(
            &ready.wall,
            &ready.plan,
            &ready.folder,
            is_stopped,
            talk,
            live,
            ready.warden.as_mut(),
        );
        // Also after an error: the command may have done something before it, and whoever reads the error has to hear of both.
        let aside = ready.plan.kept.put_aside();
        let outcome = outcome.map_err(|error| match &aside {
            Ok(()) => error,
            Err(more) => {
                let both = format!("{}; {}", error.message(), more.message());
                TrustError::new(error.code(), both)
            }
        })?;
        aside?;
        ready.dismiss();
        Ok(outcome)
    }

    /// Nothing was started, so there is nobody to look for.
    fn leave(&mut self) {
        if let Some(ready) = self.ready.take() {
            ready.dismiss();
        }
    }

    #[cfg(test)]
    fn top(&self) -> Option<std::path::PathBuf> {
        let ready = self.ready.as_ref()?;
        Some(ready.folder.top().to_path_buf())
    }
}

impl Drop for Prepared {
    fn drop(&mut self) {
        self.leave();
    }
}

impl Ready {
    fn dismiss(mut self) {
        if let Some(warden) = self.warden.take() {
            warden.dismiss();
        }
    }
}

fn run_watched(
    wall: &Wall,
    plan: &Plan,
    folder: &PrivateFolder,
    is_stopped: &mut dyn FnMut() -> bool,
    talk: Option<&Talk>,
    live: Option<&Live>,
    mut warden: Option<&mut Watched>,
) -> Result<Outcome> {
    // The caller may have taken its time. Without a warden the command would not end with its kernel.
    if warden.as_mut().is_some_and(|warden| !warden.is_there()) {
        return Err(teardown(
            "the warden of the sandbox ended before the command began",
        ));
    }
    let processes = members::of_user()?.len();
    let begin = Instant::now();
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
        Captured::up_to(plan.limits.output_bytes).emptied(plan.courier.is_some()),
        talk,
        live,
    )?;
    if let Some(live) = live {
        // intentionally ignored: a `Live` is given to one run only, and the first one keeps it.
        let _ = live.0.set(Arc::clone(&captured));
    }
    let courier = plan.courier.as_ref();
    let mut line = courier.map(|courier| Line::new(courier, folder, child.stdin.take()));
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
        let has_ended = line.as_mut().is_some_and(|line| line.look(&captured));
        is_stopped() || !has_warden || has_ended
    });
    // Without the word of the other side its command goes on. So that comes before anything is ended here.
    let status = status.or_else(|| line.as_mut()?.hang_up(&mut child));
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
    let over = captured.is_over().then_some(End::OutputLimit);
    let end = why
        .or(over)
        .or(status.map(of_status))
        .unwrap_or(End::Deadline);
    let outcome = Outcome {
        end,
        stdout,
        stderr,
        left_behind,
        has_begun: true,
        duration: begin.elapsed(),
    };
    match line {
        Some(line) => line.judge(&captured.last(1), outcome),
        None => Ok(outcome),
    }
}

fn of_status(status: ExitStatus) -> End {
    match (status.code(), status.signal()) {
        (Some(code), _) => End::Exited(code),
        (None, signal) => End::Signal(signal.unwrap_or(0)),
    }
}

/// Waits for the command, its deadline, its limit or a stop.
pub(super) fn watch(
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
        } else if captured.is_over() {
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

pub(super) fn teardown(message: &str) -> TrustError {
    TrustError::new(Code::SandboxTeardown, message)
}

/// SIGTERM, and time to end. What does not work here is found by `end_all`.
fn ask_to_end(child: &mut Child, folder: &PrivateFolder, grace: Duration) {
    let deadline = Instant::now() + grace;
    let mut looks = Looks::with_command(folder, Pid::from_raw(child.id().cast_signed()));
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
    let mut looks = Looks::with_command(folder, Pid::from_raw(child.id().cast_signed()));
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
mod tests;
