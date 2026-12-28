//! A key that a program of the owner prints, such as a password manager (plan §5.4, H12). The owner stores the words of the program and not
//! the key. The kernel runs it when a request needs the key, keeps what it has printed in memory for a while, and nowhere else.
//!
//! The words are a list and never a line of a shell. The program is a file that nobody but this user or the system can change. It gets no
//! variable of the kernel but the few below, no input, and little time, and what it prints beside the key is thrown away.

use super::{Inside, Secret, SecretName, SecretStatus, SecretStore};
use crate::error::{Code, Result, TrustError};
use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const MOST_WORDS: usize = 64;
const LONGEST_WORD: usize = 4 << 10;
/// Before the name of the key in the store. Nobody outside of this crate can name such a secret.
const COMMAND: &str = "command.";
/// So much of its output is read. A key is one line.
const MOST_OUTPUT: usize = 4 << 10;
/// Long enough for a finger on a sensor, and short enough for whoever waits for the request.
const PATIENCE: Duration = Duration::from_secs(30);
/// After this the program is asked again, so that a key that was changed there counts here.
const KEPT: Duration = Duration::from_secs(60 * 60);
const LOOK: Duration = Duration::from_millis(10);
/// What a password manager needs to find its own files. They are handed on when the kernel has them.
const HANDED_ON: [&str; 3] = ["HOME", "USER", "LOGNAME"];
/// The places of the system and of the usual package managers, and nothing that somebody has put before them.
const PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";

fn refused(why: &str) -> TrustError {
    TrustError::new(Code::SecretCommand, why)
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The words of a program, as the owner has given them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyCommand {
    words: Vec<String>,
}

impl KeyCommand {
    /// Takes the words when the first one is a program that can be run here.
    pub fn new(words: Vec<String>) -> Result<Self> {
        let is_fit = (1..=MOST_WORDS).contains(&words.len())
            && words
                .iter()
                .all(|word| word.len() <= LONGEST_WORD && !word.contains('\0'));
        if !is_fit {
            return Err(TrustError::new(
                Code::InvalidInput,
                "a command has 1 to 64 words of at most 4096 letters",
            ));
        }
        let command = Self { words };
        command.program()?;
        Ok(command)
    }

    fn name_of(name: &SecretName) -> Result<SecretName> {
        SecretName::own(&format!("{COMMAND}{}", name.as_str())).map_err(|_| {
            TrustError::new(
                Code::InvalidInput,
                "the name of a key that a program prints has at most 56 letters",
            )
        })
    }

    /// The command that stands for this key, if there is one.
    pub fn of(store: &dyn SecretStore, name: &SecretName) -> Result<Option<Self>> {
        let Ok(name) = Self::name_of(name) else {
            return Ok(None);
        };
        let Some(text) = store.read(&name, &Inside(()))? else {
            return Ok(None);
        };
        serde_json::from_slice(text.expose())
            .map(Some)
            .map_err(|_| refused("the stored command of this key is damaged"))
    }

    /// Stores the command in the place of a key.
    pub fn keep(&self, store: &dyn SecretStore, name: &SecretName) -> Result<()> {
        let text = serde_json::to_vec(self)
            .map_err(|_| TrustError::new(Code::Internal, "the command cannot be written"))?;
        store.set(&Self::name_of(name)?, Secret::new(text)?)?;
        // One name has one key: from now on the program says it.
        store.delete(name).map(|_| ())
    }

    /// Forgets the command. The answer says whether there was one.
    pub fn drop_of(store: &dyn SecretStore, name: &SecretName) -> Result<bool> {
        match Self::name_of(name) {
            Ok(name) => store.delete(&name),
            Err(_) => Ok(false),
        }
    }

    /// The file behind the first word. Whoever can change it could read the key, so nobody else may.
    fn program(&self) -> Result<PathBuf> {
        let typed = Path::new(self.words.first().map_or("", String::as_str));
        if !typed.is_absolute() {
            return Err(refused(
                "the program is named with its whole path, like /usr/local/bin/NAME",
            ));
        }
        let missing = || refused("the program of this key is not there");
        let real = typed.canonicalize().map_err(|_| missing())?;
        let meta = real.metadata().map_err(|_| missing())?;
        let is_own = |uid| uid == 0 || uid == nix::unistd::getuid().as_raw();
        if !meta.is_file() || meta.mode() & 0o111 == 0 {
            return Err(refused("the program of this key is no program"));
        }
        // Whoever can write into a folder above it can put another file in its place. In one with the sticky bit everybody changes only
        // what is their own. A group is no reason: package managers give their folders to the administrators.
        let folders_hold = real.ancestors().skip(1).all(|folder| {
            folder.metadata().is_ok_and(|meta| {
                is_own(meta.uid()) && (meta.mode() & 0o002 == 0 || meta.mode() & 0o1000 != 0)
            })
        });
        if !is_own(meta.uid()) || meta.mode() & 0o022 != 0 || !folders_hold {
            return Err(refused(
                "the program of this key can be changed by somebody else than you",
            ));
        }
        Ok(real)
    }

    /// Refuses a program that lies in one of these folders, and one with words that lead there, such as a script for a shell. The folders are
    /// real ones in which a model can write: it could say there what this program does, and no sandbox is around it.
    pub fn check_apart(&self, folders: &[PathBuf]) -> Result<()> {
        if self.words.iter().any(|word| leads_into(word, folders)) {
            return Err(refused(
                "the program of this key, or a file in its words, lies in the folder of a project, where a model can change it. Keep it in another folder",
            ));
        }
        Ok(())
    }

    /// Runs the program and takes the one line that it prints. Nothing of its output is in an error.
    pub fn run(&self) -> Result<Secret> {
        self.fetch_within(PATIENCE)
    }

    fn fetch_within(&self, patience: Duration) -> Result<Secret> {
        // It can have been replaced since it was stored.
        let program = self.program()?;
        let (name, words) = self
            .words
            .split_first()
            .ok_or_else(|| refused("no words"))?;
        let mut command = Command::new(program);
        command
            .arg0(name)
            .args(words)
            .env_clear()
            .env("PATH", PATH)
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0);
        for name in HANDED_ON {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let child = command
            .spawn()
            .map_err(|_| refused("the program of this key cannot be started"))?;
        printed_by(child, Instant::now() + patience)
    }
}

/// Whether a word of a program is a place in one of these folders, which are real ones. The program begins in a folder with nothing in it, so a word
/// without a beginning leads nowhere. Most words are no path at all.
pub(crate) fn leads_into(word: &str, folders: &[PathBuf]) -> bool {
    let named = Path::new("/").join(word);
    let real = named.canonicalize().ok();
    // Whoever can write where a link stands can turn it.
    let stands_in = named.parent().and_then(|parent| parent.canonicalize().ok());
    let mut places = [real, stands_in].into_iter().flatten();
    places.any(|place| folders.iter().any(|folder| place.starts_with(folder)))
}

/// Ends the program and everything that it has started, however this ends.
struct Ending(Child);

impl Drop for Ending {
    fn drop(&mut self) {
        // intentionally ignored: it fails only when all of them have ended already.
        let _ = killpg(Pid::from_raw(self.0.id().cast_signed()), Signal::SIGKILL);
        // intentionally ignored: it fails only when somebody has asked for the end before.
        let _ = self.0.wait();
    }
}

fn printed_by(child: Child, until: Instant) -> Result<Secret> {
    let late = || refused("the program of this key has not ended in time");
    let mut child = Ending(child);
    let Some(output) = child.0.stdout.take() else {
        return Err(refused("the program of this key has no output"));
    };
    let (says, said) = channel();
    // It ends with the program, or with whoever of its helpers holds the output: the end of this function ends them all.
    thread::spawn(move || {
        // Of its full size from the beginning, so that no copy stays behind when it grows.
        let mut bytes = Zeroizing::new(Vec::with_capacity(MOST_OUTPUT + 1));
        let read = output
            .take(MOST_OUTPUT as u64 + 1)
            .read_to_end(&mut bytes)
            .is_ok();
        // intentionally ignored: whoever waited for the key has given up.
        let _ = says.send(read.then_some(bytes));
    });
    let left = until.saturating_duration_since(Instant::now());
    let bytes = said.recv_timeout(left).map_err(|_| late())?;
    let mut bytes = bytes.ok_or_else(|| refused("the output of the program cannot be read"))?;
    let status = loop {
        match child.0.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => thread::sleep(LOOK),
            _ => return Err(late()),
        }
    };
    if !status.success() {
        return Err(refused(
            "the program of this key has ended with an error. Run it yourself to see why",
        ));
    }
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
        if bytes.last() == Some(&b'\r') {
            bytes.pop();
        }
    }
    // Words such as "sign in first" are no key, and a header could not carry them.
    if bytes.len() > MOST_OUTPUT || !bytes.iter().all(u8::is_ascii_graphic) {
        return Err(no_key());
    }
    Secret::new(std::mem::take(&mut *bytes)).map_err(|_| no_key())
}

fn no_key() -> TrustError {
    refused("the program of this key has not printed one line with a key")
}

/// One key as its program has printed it.
struct Printed {
    by: KeyCommand,
    secret: Secret,
    since: Instant,
}

/// What the programs have printed, in the memory of this kernel alone.
#[derive(Default)]
pub struct Fetched {
    kept: Mutex<BTreeMap<SecretName, Printed>>,
    /// Two requests at once ask the program, and the person behind it, only once.
    asks: Mutex<()>,
}

impl std::fmt::Debug for Fetched {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Fetched")
    }
}

impl Fetched {
    /// The store for a request that needs this key. When a program says the key, it is asked in the moment in which the request is sent, by
    /// whoever sends it, and the store behind never has the key. With `may_run` false no program starts: what was printed before still counts.
    /// `closed` gives the folders of `KeyCommand::check_apart`, and it is asked only when there is a program.
    pub fn store_for(
        self: &Arc<Self>,
        behind: Arc<dyn SecretStore>,
        name: &SecretName,
        may_run: bool,
        closed: &dyn Fn() -> Result<Vec<PathBuf>>,
    ) -> Result<Arc<dyn SecretStore>> {
        if behind.status(name)? == SecretStatus::Present {
            return Ok(behind);
        }
        let Some(command) = KeyCommand::of(behind.as_ref(), name)? else {
            return Ok(behind);
        };
        command.check_apart(&closed()?)?;
        Ok(Arc::new(WithCommand {
            behind,
            name: name.clone(),
            command,
            may_run,
            fetched: Arc::clone(self),
        }))
    }

    /// What this command has printed, or prints now.
    fn printed(&self, name: &SecretName, command: &KeyCommand, may_run: bool) -> Result<Secret> {
        if let Some(secret) = self.copy_of(name, command) {
            return Ok(secret);
        }
        if !may_run {
            return Err(refused(
                "this key comes from a program that may ask a person, and nobody is at this run",
            ));
        }
        let _one_at_a_time = locked(&self.asks);
        // Somebody else may have asked while this one waited.
        if let Some(secret) = self.copy_of(name, command) {
            return Ok(secret);
        }
        let secret = command.run()?;
        self.keep(name, command, copy(&secret)?);
        Ok(secret)
    }

    /// What the program of a new command prints now, while the owner is there. It can take its time, so whoever calls holds no lock.
    pub fn try_out(&self, name: &SecretName, command: &KeyCommand) -> Result<Secret> {
        KeyCommand::name_of(name)?;
        let _one_at_a_time = locked(&self.asks);
        command.run()
    }

    /// Stores a command whose program has printed this.
    pub fn set(
        &self,
        store: &dyn SecretStore,
        name: &SecretName,
        command: &KeyCommand,
        printed: Secret,
    ) -> Result<()> {
        command.keep(store, name)?;
        self.keep(name, command, printed);
        Ok(())
    }

    /// Everything that the programs have printed, for whoever takes secrets out of a text. Also what is asked for again by now.
    pub fn secrets(&self) -> Result<Vec<Secret>> {
        let kept = locked(&self.kept);
        kept.values().map(|one| copy(&one.secret)).collect()
    }

    pub fn forget(&self, name: &SecretName) {
        locked(&self.kept).remove(name);
    }

    fn keep(&self, name: &SecretName, command: &KeyCommand, secret: Secret) {
        let one = Printed {
            by: command.clone(),
            secret,
            since: Instant::now(),
        };
        locked(&self.kept).insert(name.clone(), one);
    }

    /// What another command has printed for this name is not the key any more.
    fn copy_of(&self, name: &SecretName, command: &KeyCommand) -> Option<Secret> {
        let kept = locked(&self.kept);
        let one = kept.get(name)?;
        let counts = one.since.elapsed() < KEPT && one.by == *command;
        counts.then(|| copy(&one.secret).ok()).flatten()
    }
}

fn copy(secret: &Secret) -> Result<Secret> {
    Secret::new(secret.expose().to_vec())
}

/// A store in which a program says one of the keys.
#[derive(Debug)]
struct WithCommand {
    behind: Arc<dyn SecretStore>,
    name: SecretName,
    command: KeyCommand,
    may_run: bool,
    fetched: Arc<Fetched>,
}

impl SecretStore for WithCommand {
    fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        self.behind.set(name, secret)
    }

    fn delete(&self, name: &SecretName) -> Result<bool> {
        self.behind.delete(name)
    }

    fn read(&self, name: &SecretName, inside: &Inside) -> Result<Option<Secret>> {
        if *name == self.name {
            let printed = self.fetched.printed(name, &self.command, self.may_run);
            return printed.map(Some);
        }
        self.behind.read(name, inside)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use nix::sys::signal::kill;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    /// A program of the test that prints a key, but not before its helper or itself has ended.
    fn slow(folder: &Path, lines: &str) -> KeyCommand {
        let path = folder.join("manager");
        fs::write(&path, format!("#!/bin/sh\n{lines}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        KeyCommand::new(vec![path.to_str().unwrap().to_owned()]).unwrap()
    }

    #[test]
    fn after_an_hour_the_program_is_asked_again() {
        let folder = tempfile::tempdir().unwrap();
        let starts = folder.path().join("starts");
        let lines = format!(
            "echo x >> '{}'\necho a-word-for-this-test",
            starts.display()
        );
        let (name, command) = (
            SecretName::new("a.key").unwrap(),
            slow(folder.path(), &lines),
        );
        let fetched = Fetched::default();
        let count = || fs::read_to_string(&starts).unwrap().lines().count();
        for _ in 0..2 {
            fetched.printed(&name, &command, true).unwrap();
            assert_eq!(count(), 1);
        }
        let long_ago = Instant::now().checked_sub(KEPT).unwrap();
        locked(&fetched.kept).get_mut(&name).unwrap().since = long_ago;
        // It is still taken out of every text.
        assert_eq!(fetched.secrets().unwrap().len(), 1);
        fetched.printed(&name, &command, true).unwrap();
        assert_eq!(count(), 2);
    }

    #[test]
    fn a_program_that_takes_too_long_is_ended_with_its_helpers() {
        let folder = tempfile::tempdir().unwrap();
        let pids = folder.path().join("pids");
        let note = format!("echo $$ >> '{}'", pids.display());
        let helper = format!("sh -c 'echo $$ >> \"{}\"; sleep 60' &", pids.display());
        for lines in [
            format!("{note}\n{helper}\nsleep 60\necho a-word-for-this-test"),
            // It has ended itself, and its helper holds the output.
            format!("{note}\n{helper}\necho a-word-for-this-test"),
            // The output has ended, and the program has not. Its helper does not hold the output.
            format!(
                "{note}\n(exec >&- 2>&-; {helper} wait) &\necho a-word-for-this-test\nexec >&- 2>&-\nsleep 60"
            ),
        ] {
            let command = slow(folder.path(), &lines);
            // On a busy computer the program itself begins late. Then this has seen nothing yet, and it waits longer.
            let mut patience = Duration::from_secs(1);
            let started = loop {
                let _ = fs::remove_file(&pids);
                let began = Instant::now();
                let error = command.fetch_within(patience).unwrap_err();
                assert_eq!(error.code(), Code::SecretCommand);
                assert!(error.to_string().contains("in time"), "{error}");
                assert!(began.elapsed() < patience + Duration::from_secs(20));
                let started = fs::read_to_string(&pids).unwrap_or_default();
                if started.lines().count() == 2 {
                    break started;
                }
                patience *= 2;
                assert!(patience < Duration::from_secs(40), "{lines}: {started}");
            };
            for pid in started.lines() {
                let pid = Pid::from_raw(pid.parse().unwrap());
                let until = Instant::now() + Duration::from_secs(10);
                // A helper that nobody has waited for yet is still in the list for a moment.
                while kill(pid, None).is_ok() {
                    assert!(Instant::now() < until, "{pid} is still there");
                    thread::sleep(LOOK);
                }
            }
        }
    }
}
