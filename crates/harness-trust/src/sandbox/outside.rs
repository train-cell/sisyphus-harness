//! A program of the owner that gets stored keys in its environment, such as the one of a server of tools (D218). It runs outside of the sandbox and
//! can do what the owner can, so nothing here says that it may start: a person has said yes to its words, its variables and the names of its keys.
//!
//! Between the kernel and the program stands the kernel's own binary, the keeper. It is the first process of a group, and as long as the kernel has not
//! collected it nobody else can have the number of that group. So whoever is ended with this number is ours. The keeper ends the group when the
//! program ends and when the kernel is gone. A program that leaves its group is not found any more.

use super::run::{Captured, End, Outcome, Stop, watch};
use super::streams::only_streams;
use super::{Talk, Warden};
use crate::error::{Code, Result, TrustError, io_error};
use crate::secrets::{Secret, SecretName, SecretStore, leads_into, needed};
use nix::errno::Errno;
use nix::sys::signal::{SigSet, Signal, killpg};
use nix::unistd::{Pid, getpgrp, getpid, getppid};
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

/// The word that makes a program the keeper of the program after it.
pub const WORD: &str = "program-keeper";
/// Programs of the system and of the usual package managers. Whatever else somebody has in their path does not count.
const PATHS: &str = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";
/// What the kernel says itself. The file of the owner can name another value, and no key.
const OURS: [&str; 4] = ["PATH", "HOME", "TMPDIR", "LANG"];
/// So many letters have the names of the keys and of their variables together, with the words between them. The question names all of them, and it
/// has no room for more.
const NAMED: usize = 220;
const WORDS_OF_KEY: usize = 20;
/// Between the word to end and the end.
const GRACE: Duration = Duration::from_secs(2);
/// So long whoever the program has left behind has for its last words.
const LEFT_BEHIND: Duration = Duration::from_millis(200);
const LOOK: Duration = Duration::from_millis(50);
/// Between the last signal and the end of everybody. Only what the system itself holds takes longer.
const GONE: Duration = Duration::from_secs(5);
/// So much of its complaints is kept.
const COMPLAINTS: usize = 16 * 1024;
/// Nobody ends it because of its age: it lives as long as its run.
const FOR_EVER: Duration = Duration::from_secs(10 * 365 * 24 * 3600);

/// A program with the names of its keys, as it stands in the file of the owner. It has no value of a key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Program {
    argv: Vec<String>,
    environment: BTreeMap<String, String>,
    keys: BTreeMap<String, SecretName>,
}

/// The values for the variables of one start. They cannot be printed, and they are cleared when the program has them.
#[derive(Debug, Default)]
pub struct Keys(Vec<(String, Secret)>);

fn denied(why: String) -> TrustError {
    TrustError::new(Code::Denied, why)
}

/// `NAME`, as every shell takes it.
fn is_variable(name: &str) -> bool {
    name.starts_with(|sign: char| sign.is_ascii_alphabetic() || sign == '_')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

impl Program {
    /// The error says what is wrong and repeats nothing: somebody could have written the key itself there.
    pub fn new(
        argv: Vec<String>,
        environment: BTreeMap<String, String>,
        keys: BTreeMap<String, SecretName>,
    ) -> std::result::Result<Self, &'static str> {
        if argv.first().is_none_or(String::is_empty) || argv.iter().any(|word| word.contains('\0'))
        {
            return Err("it names no program");
        }
        let is_plain =
            |(name, value): (&String, &String)| is_variable(name) && !value.contains('\0');
        if !environment.iter().all(is_plain) {
            return Err("a variable in env has no plain name");
        }
        let named = keys
            .iter()
            .map(|(variable, name)| variable.len() + name.as_str().len() + WORDS_OF_KEY);
        if keys.is_empty() || !keys.keys().all(|name| is_variable(name)) {
            return Err("keys has plain names of variables");
        }
        if named.sum::<usize>() > NAMED {
            return Err("keys has more names than one question can show");
        }
        if keys
            .keys()
            .any(|name| OURS.contains(&name.as_str()) || environment.contains_key(name))
        {
            return Err("a variable in keys has another meaning, or stands in env too");
        }
        // Any other piece is the folder in which the program or one of its helpers works at that moment, and that can be a project.
        let is_whole = |path: &String| path.split(':').all(|folder| folder.starts_with('/'));
        if !environment.get("PATH").is_none_or(is_whole) {
            return Err("PATH in env has a folder without its whole path, or an empty one");
        }
        Ok(Self {
            argv,
            environment,
            keys,
        })
    }

    #[must_use]
    pub fn argv(&self) -> &[String] {
        &self.argv
    }

    #[must_use]
    pub const fn environment(&self) -> &BTreeMap<String, String> {
        &self.environment
    }

    /// The variables, each with the name of its key.
    #[must_use]
    pub const fn keys(&self) -> &BTreeMap<String, SecretName> {
        &self.keys
    }

    fn path(&self) -> &str {
        self.environment.get("PATH").map_or(PATHS, String::as_str)
    }

    /// Refuses a program that lies in these folders, or that is led there by its words or its variables: a model can write there, and then its text
    /// would be the program that gets the key. `from` is the folder in which it starts.
    pub fn check_apart(&self, from: &Path, folders: &[PathBuf]) -> Result<()> {
        let found = self.found()?;
        let own = found.to_string_lossy();
        let words = self.argv.iter().chain(self.environment.values());
        let mut words = words.map(String::as_str).chain([own.as_ref()]);
        if words.any(|word| leads_into(word, from, folders)) {
            return Err(denied("this program, or a place in its words or its variables, lies in the folder of a project, where a model can change it. So it gets no key. Keep it in another folder".to_owned()));
        }
        Ok(())
    }

    fn found(&self) -> Result<PathBuf> {
        let name = &self.argv[0];
        let is_program = |place: &PathBuf| {
            place.is_absolute()
                && place
                    .metadata()
                    .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        };
        let found = if name.contains('/') {
            Some(PathBuf::from(name)).filter(is_program)
        } else {
            self.path()
                .split(':')
                .map(|folder| Path::new(folder).join(name))
                .find(is_program)
        };
        found.ok_or_else(|| {
            denied("a program that gets a key is one of the system or of a package manager, or it is written with its whole path. This one is not there".to_owned())
        })
    }

    /// Takes the values out of the stores. A program that prints a key can ask a person meanwhile.
    pub fn take_keys(
        &self,
        open: impl Fn(&SecretName) -> Result<Arc<dyn SecretStore>>,
    ) -> Result<Keys> {
        let take = |(variable, name): (&String, &SecretName)| {
            Ok((variable.clone(), needed(open(name)?.as_ref(), name)?))
        };
        self.keys.iter().map(take).collect::<Result<_>>().map(Keys)
    }

    /// Starts the program in its own folder and returns when nobody of its group is left. What it says goes to `talk`, and the outcome has its first
    /// complaints.
    pub fn talk(
        &self,
        keys: Keys,
        folder: &Path,
        warden: &Warden,
        stop: &Stop,
        talk: &Talk,
    ) -> Result<Outcome> {
        let outcome = self
            .start(keys, folder, warden, stop)
            .and_then(|child| run(child, stop, talk));
        talk.end();
        outcome
    }

    fn start(
        &self,
        Keys(keys): Keys,
        folder: &Path,
        warden: &Warden,
        stop: &Stop,
    ) -> Result<Option<Child>> {
        if stop.is_set() {
            return Ok(None);
        }
        // It was looked at before the yes was used.
        let program = self.found()?;
        // `npx` starts `node`, which often lies beside it.
        let beside = program.parent().unwrap_or(Path::new("/"));
        let path = format!("{}:{}", beside.display(), self.path());
        let mut command = Command::new(warden.program());
        only_streams(&mut command);
        command
            .arg(WORD)
            .arg(getpid().to_string())
            .arg(program)
            .args(&self.argv[1..])
            .env_clear()
            .env("HOME", folder)
            .env("TMPDIR", folder)
            .env("LANG", "en_US.UTF-8")
            .envs(&self.environment)
            .env("PATH", path)
            .envs(
                keys.iter()
                    .map(|(name, value)| (name, OsStr::from_bytes(value.expose()))),
            )
            .current_dir(folder)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let failed = |error| io_error(Code::Denied, "the program cannot be started", &error);
        command.spawn().map(Some).map_err(failed)
    }
}

fn run(child: Option<Child>, stop: &Stop, talk: &Talk) -> Result<Outcome> {
    let begin = Instant::now();
    let captured = Arc::new(Captured::up_to(COMPLAINTS));
    let Some(mut child) = child else {
        return Ok(outcome(End::Stopped, &captured, begin, false));
    };
    if let Some(stream) = child.stdout.take() {
        captured.pass_on(talk, stream);
    }
    if let Some(stream) = child.stderr.take() {
        captured.read_first(1, stream);
    }
    if let Some(input) = child.stdin.take() {
        talk.feed(input);
    }
    let (status, why) = watch(&mut child, &captured, FOR_EVER, || stop.is_set());
    if status.is_none() {
        end_group(&mut child)?;
    }
    wait_for_nobody(Pid::from_raw(child.id().cast_signed()))?;
    // The keeper ends its group and itself with it, so its own end says nothing about the program.
    Ok(outcome(
        why.unwrap_or(End::Exited(0)),
        &captured,
        begin,
        true,
    ))
}

fn outcome(end: End, captured: &Captured, begin: Instant, has_begun: bool) -> Outcome {
    let [stdout, stderr] = captured.finish();
    Outcome {
        end,
        stdout,
        stderr,
        left_behind: 0,
        has_begun,
        duration: begin.elapsed(),
    }
}

/// The number of the group is ours until the keeper was collected, and that is the last step here.
fn end_group(child: &mut Child) -> Result<()> {
    let group = Pid::from_raw(child.id().cast_signed());
    // intentionally ignored: a group that has just ended needs no signal.
    let _ = killpg(group, Signal::SIGTERM);
    let until = Instant::now() + GRACE;
    while matches!(child.try_wait(), Ok(None)) {
        if Instant::now() >= until {
            // intentionally ignored: as above.
            let _ = killpg(group, Signal::SIGKILL);
            break;
        }
        thread::sleep(LOOK);
    }
    let failed = |error| {
        io_error(
            Code::SandboxTeardown,
            "the end of the program cannot be seen",
            &error,
        )
    };
    child.wait().map(|_| ()).map_err(failed)
}

/// A killed program takes a moment to go. Nothing is sent to the group any more, only asked: its number is free as soon as nobody is in it.
fn wait_for_nobody(group: Pid) -> Result<()> {
    let until = Instant::now() + GONE;
    while killpg(group, None) != Err(Errno::ESRCH) {
        if Instant::now() >= until {
            return Err(TrustError::new(
                Code::SandboxTeardown,
                "a program that this one has started is still there",
            ));
        }
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

/// The work of the keeper, in its own process: the number of the kernel and the program with its words. It comes back only when it could not begin.
pub fn keep(mut words: impl Iterator<Item = OsString>) -> Result<()> {
    let unusable = || TrustError::new(Code::InvalidInput, "only the kernel starts a keeper");
    let kernel = words
        .next()
        .and_then(|word| word.to_str()?.parse().ok())
        .map(Pid::from_raw);
    let (Some(kernel), Some(program)) = (kernel, words.next()) else {
        return Err(unusable());
    };
    // It ends its whole group, and that of somebody else is not its own.
    if getpgrp() != getpid() {
        return Err(unusable());
    }
    // A word to the group is for the program. The keeper stays until nobody else is there.
    SigSet::all().thread_block().map_err(|_| unusable())?;
    let mut command = Command::new(program);
    only_streams(&mut command);
    let started = command.args(words).spawn();
    let failed = |error| io_error(Code::Denied, "the program cannot be started", &error);
    let mut child = started.map_err(failed)?;
    let mut is_there = || matches!(child.try_wait(), Ok(None));
    while is_there() && getppid() == kernel {
        thread::sleep(LOOK);
    }
    // intentionally ignored: the group has at least this process.
    let _ = killpg(getpgrp(), Signal::SIGTERM);
    let until = Instant::now() + GRACE;
    while is_there() && Instant::now() < until {
        thread::sleep(LOOK);
    }
    thread::sleep(LEFT_BEHIND);
    killpg(getpgrp(), Signal::SIGKILL).map_err(|_| unusable())
}
