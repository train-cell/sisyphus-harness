//! A program in the sandbox that speaks for a command on another computer: `ssh` (D71). What it needs besides a sandbox stands here, and so
//! does the talk between the kernel and the script on the other side (`place::remote`).
//!
//! The kernel holds the input of `ssh` open for as long as the command may run. Its first line lets the command begin, and its end is the word
//! to end it. That first line is a random word too. The script says it when the command has ended, and it stands in the words of no program
//! there, so the command cannot say it. So the answer says what is known: that the command has not begun, that it has ended with everything in
//! its group, or that nobody knows.

use super::folder::PrivateFolder;
use super::run::{Captured, End, Outcome, teardown};
use crate::error::{Code, Result, io_error};
use nix::unistd::{getgid, getuid};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

/// So long the other side has to end the command: first it asks, after five seconds it kills, and the line may be slow.
const FAREWELL: Duration = Duration::from_secs(20);
const PAUSE: Duration = Duration::from_millis(10);
/// So long after its end a command keeps the line open when something that it has started still holds its output.
const LINGER: Duration = Duration::from_secs(2);
/// The sign of the end is not longer, and a little may come after it.
const LAST_WORDS: usize = 4096;
/// With this code `ssh` says that it has failed itself. A command can have the same one.
const OF_SSH: i32 = 255;

/// What the sandbox gives such a program besides.
#[derive(Clone, PartialEq, Eq)]
pub struct Courier {
    /// Files in its home, which is made for this one run. Only this user can read them, and they go as soon as the other side has answered:
    /// a command can run for an hour, and nobody cleans up after a kernel that was killed together with its warden.
    pub files: Vec<(&'static str, Zeroizing<Vec<u8>>)>,
    /// The random word with which the other side begins what it says to the kernel.
    pub sign: String,
}

/// One of the files is a key, so none of them is ever shown.
impl std::fmt::Debug for Courier {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.files.iter().map(|(name, _)| *name).collect();
        f.debug_struct("Courier").field("files", &names).finish()
    }
}

impl Courier {
    /// Puts the files where the program looks for them, and a list of users with this one alone. `ssh` does not start for a user without a
    /// name, and on Linux the list of this computer stays outside (`bwrap`).
    pub(super) fn lay(&self, folder: &PrivateFolder) -> Result<()> {
        let users = format!("user:x:{}:{}::/:/bin/sh\n", getuid(), getgid());
        let files = self.files.iter();
        let files = files.map(|(name, bytes)| (folder.home().join(name), bytes.as_slice()));
        for (place, bytes) in files.chain([(folder.users(), users.as_bytes())]) {
            let mut file = OpenOptions::new();
            file.write(true).create_new(true).mode(0o600);
            let written = file.open(place);
            written
                .and_then(|mut file| file.write_all(bytes))
                .map_err(|error| {
                    let what = "the files for the other computer cannot be written";
                    io_error(Code::SandboxUnavailable, what, &error)
                })?;
        }
        Ok(())
    }
}

/// A word that nobody can guess.
pub(super) fn random_word() -> String {
    let random: [u8; 16] = rand::random();
    random.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The line to the other side while the program runs.
#[derive(Debug)]
pub(super) struct Line {
    input: Option<ChildStdin>,
    /// With this the other side says that it is ready. Every program of the user there can see it.
    sign: String,
    /// With this it says that the command has ended.
    word: String,
    /// What the program has read when the other side is ready.
    files: Vec<PathBuf>,
    has_begun: bool,
    /// The other side has said that the command has ended.
    ended: Option<Instant>,
    /// It was not the program that ended, but something held the line open and nobody waited for it.
    is_left: bool,
}

impl Line {
    pub(super) fn new(
        courier: &Courier,
        folder: &PrivateFolder,
        input: Option<ChildStdin>,
    ) -> Self {
        let files = courier.files.iter();
        Self {
            input,
            sign: courier.sign.clone(),
            word: random_word(),
            files: files.map(|(name, _)| folder.home().join(name)).collect(),
            has_begun: false,
            ended: None,
            is_left: false,
        }
    }

    /// Asked again and again: lets the command begin as soon as the other side is ready. True when the command has ended there and only
    /// something that it has left behind still holds the line.
    pub(super) fn look(&mut self, captured: &Captured) -> bool {
        if !self.has_begun {
            if contains(&captured.stream_from(1, 0), &self.ready()) {
                // From here on it may have begun, also when this fails.
                self.has_begun = true;
                for file in self.files.drain(..) {
                    // intentionally ignored: the folder goes at the end, and everything that is in it.
                    let _ = fs::remove_file(file);
                }
                let word = format!("{}\n", self.word);
                // intentionally ignored: a broken line ends `ssh`, and its end is what counts.
                let _ = self
                    .input
                    .as_mut()
                    .map(|input| input.write_all(word.as_bytes()));
            }
            return false;
        }
        if self.ended.is_none() && contains(&captured.last(1, LAST_WORDS), &self.end()) {
            self.ended = Some(Instant::now());
        }
        self.is_left = self.ended.is_some_and(|since| since.elapsed() >= LINGER);
        self.is_left
    }

    fn ready(&self) -> String {
        format!("{} begin\n", self.sign)
    }

    fn end(&self) -> String {
        format!("\n{} end ", self.word)
    }

    /// Tells the other side to end the command, and waits for it.
    pub(super) fn hang_up(&mut self, child: &mut Child) -> Option<ExitStatus> {
        drop(self.input.take());
        if self.is_left {
            return None;
        }
        let deadline = Instant::now() + FAREWELL;
        // Nothing has begun, so there is nothing to wait for.
        while self.has_begun && Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                return Some(status);
            }
            thread::sleep(PAUSE);
        }
        None
    }

    /// What is known about the command, now that `ssh` has ended. The signs of the other side are taken out of its output.
    pub(super) fn judge(
        &self,
        status: Option<ExitStatus>,
        mut outcome: Outcome,
    ) -> Result<Outcome> {
        let ready = self.ready();
        let said = &mut outcome.stderr;
        if let Some(at) = find(said, ready.as_bytes()) {
            said.drain(at..at + ready.len());
        }
        let end = self.end();
        // The last one: a command could print something like it, but never after its end.
        let last = said
            .windows(end.len())
            .rposition(|part| part == end.as_bytes());
        let mut code = status.and_then(|status| status.code());
        if let Some(at) = last {
            let rest = String::from_utf8_lossy(&said[at + end.len()..]).into_owned();
            let own = rest
                .split_whitespace()
                .next()
                .and_then(|word| word.parse().ok());
            code = own.or(code);
            said.truncate(at);
        }
        if !self.has_begun {
            // `ssh` or the script has said why. A shell says it with a code too when a program cannot start.
            let mut text = b"The command has not begun on the other computer. ".to_vec();
            text.append(said);
            outcome.stderr = text;
            return Ok(outcome);
        }
        // Only the script answers with another code than the one of `ssh`, and only when nothing of its group is left.
        let is_known = last.is_some() || code.is_some_and(|code| code != OF_SSH);
        if self.is_left {
            // What it left behind has left its group too, so nobody ends it (`place::remote`).
            outcome.end = code.map_or(outcome.end, End::Exited);
            outcome.left_behind = 1;
        }
        if is_known {
            return Ok(outcome);
        }
        Err(teardown(
            "nobody knows whether the command on the other computer has ended, because the line to it broke; its script there ends it when it sees that too",
        ))
    }
}

fn find(text: &[u8], part: &[u8]) -> Option<usize> {
    text.windows(part.len()).position(|other| other == part)
}

fn contains(text: &[u8], part: &str) -> bool {
    find(text, part.as_bytes()).is_some()
}
