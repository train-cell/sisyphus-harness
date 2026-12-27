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
/// So long after its end a command keeps the line open without a word on it, when something that it has started still holds its output.
const LINGER: Duration = Duration::from_secs(2);
/// The other computer sends the end before the rest of the output, up to two megabytes that wait there. On a slow line they need their time,
/// and something that was left behind can write on for good.
const LONGEST_LINGER: Duration = Duration::from_secs(30);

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
    /// When the other side has said that the command has ended, and with which code.
    ended: Option<(Instant, i32)>,
    /// How much has come, and since when it is no more.
    heard: (u64, Instant),
    /// The line was cut after the end of the command, while something still held it open: a program that was left behind, or output on its way.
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
            heard: (0, Instant::now()),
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
        if self.ended.is_none() {
            let told = self.end_in(&captured.last(1));
            self.ended = told.map(|(_, code)| (Instant::now(), code));
        }
        let count = captured.count();
        if count != self.heard.0 {
            self.heard = (count, Instant::now());
        }
        let is_quiet = self.heard.1.elapsed() >= LINGER;
        self.ended.as_ref().is_some_and(|(since, _)| {
            since.elapsed() >= if is_quiet { LINGER } else { LONGEST_LINGER }
        })
    }

    fn ready(&self) -> String {
        format!("{} begin\n", self.sign)
    }

    /// Where the other side says the end of the command, and its code. The last one: a command could print something like it, but never after
    /// its end.
    fn end_in(&self, text: &[u8]) -> Option<(usize, i32)> {
        let sign = format!("\n{} end ", self.word);
        let mut parts = text.windows(sign.len());
        let at = parts.rposition(|part| part == sign.as_bytes())?;
        let rest = String::from_utf8_lossy(&text[at + sign.len()..]);
        let (code, _) = rest.split_once('\n')?;
        Some((at, code.parse().ok()?))
    }

    /// Tells the other side to end the command, and waits for it. One that has ended already leaves nothing to wait for.
    pub(super) fn hang_up(&mut self, child: &mut Child) -> Option<ExitStatus> {
        drop(self.input.take());
        if self.ended.is_some() {
            let status = child.try_wait().ok().flatten();
            self.is_left = status.is_none();
            return status;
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

    /// What is known about the command, now that `ssh` has ended. `last` is the end of what it has said, and there may be more of it than in the
    /// output. The signs of the other side are taken out of that.
    ///
    /// Only the script knows how the command has ended, and its word says so. The code of `ssh` alone is no proof: the command can kill the
    /// script, and the other computer can have a program of its own around it that answers then.
    pub(super) fn judge(&self, last: &[u8], mut outcome: Outcome) -> Result<Outcome> {
        let ready = self.ready();
        let said = &mut outcome.stderr;
        if let Some(at) = find(said, ready.as_bytes()) {
            said.drain(at..at + ready.len());
        }
        if !self.has_begun {
            // `ssh` or the script has said why. A shell says it with a code too when a program cannot start.
            let mut text = b"The command has not begun on the other computer. ".to_vec();
            text.append(said);
            outcome.stderr = text;
            outcome.has_begun = false;
            return Ok(outcome);
        }
        let told = self.end_in(said);
        if let Some((at, _)) = told {
            said.truncate(at);
        }
        let told = told.or_else(|| self.end_in(last)).map(|(_, code)| code);
        let Some(code) = told.or(self.ended.map(|(_, code)| code)) else {
            return Err(teardown(
                "nobody knows whether the command on the other computer has ended, because the line to it broke; its script there ends it when it sees that too",
            ));
        };
        // What it left behind has left its group too, so nobody ends it (`place::remote`). A program of this side that was still there is none of
        // the command.
        outcome.left_behind = usize::from(self.is_left);
        // The word had come before anybody here has ended anything, so neither a stop nor its time was the end of the command.
        let has_ended_before = self.ended.is_some() && outcome.end != End::OutputLimit;
        // Or `ssh` has ended by itself, with a code or by a signal of its own.
        if has_ended_before || matches!(outcome.end, End::Exited(_) | End::Signal(_)) {
            outcome.end = End::Exited(code);
        }
        Ok(outcome)
    }
}

fn find(text: &[u8], part: &[u8]) -> Option<usize> {
    text.windows(part.len()).position(|other| other == part)
}

fn contains(text: &[u8], part: &str) -> bool {
    find(text, part.as_bytes()).is_some()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use std::process::Command;

    fn begun() -> Line {
        Line {
            input: None,
            sign: random_word(),
            word: random_word(),
            files: Vec::new(),
            has_begun: true,
            ended: None,
            heard: (0, Instant::now()),
            is_left: false,
        }
    }

    /// What is known here of a program whose last words were these.
    fn outcome(end: End, stderr: &str) -> Outcome {
        Outcome {
            end,
            stdout: Vec::new(),
            stderr: stderr.into(),
            left_behind: 0,
            has_begun: true,
            duration: Duration::ZERO,
        }
    }

    /// The carrier of `ssh` can live a moment longer than `ssh`. That is a program of this side, and nothing of the command is left there.
    #[test]
    fn a_program_of_this_side_is_nothing_that_the_command_has_left() {
        let line = begun();
        let mut found = outcome(End::Exited(0), &format!("oops\n\n{} end 3\n", line.word));
        found.left_behind = 1;
        let found = line.judge(b"", found).unwrap();
        assert_eq!((found.end, found.left_behind), (End::Exited(3), 0));
        assert_eq!(found.stderr, b"oops\n");
    }

    /// The command has ended, and the rest of its output is still on the way when somebody says stop or its time is over. That is not how it has
    /// ended. The line is cut at once, and the answer tells it.
    #[test]
    fn a_stop_after_the_end_has_not_ended_the_command() {
        for (why, end) in [
            (End::Stopped, End::Exited(3)),
            (End::Deadline, End::Exited(3)),
            // Its output is not whole, and that counts more.
            (End::OutputLimit, End::OutputLimit),
        ] {
            let mut line = begun();
            line.ended = Some((Instant::now(), 3));
            let mut child = Command::new("/bin/sleep").arg("600").spawn().unwrap();
            let begin = Instant::now();
            assert_eq!(line.hang_up(&mut child), None);
            let waited = begin.elapsed();
            child.kill().unwrap();
            child.wait().unwrap();
            assert!(waited < Duration::from_secs(5), "{waited:?}");
            let found = line.judge(b"", outcome(why, "")).unwrap();
            assert_eq!((found.end, found.left_behind), (end, 1));
        }
        // Here the end came after the stop, and because of it.
        let line = begun();
        let told = outcome(End::Stopped, &format!("\n{} end 143\n", line.word));
        let found = line.judge(b"", told).unwrap();
        assert_eq!((found.end, found.left_behind), (End::Stopped, 0));
    }

    /// Somebody kills `ssh` here after the script has said the end: that signal is not how the command has ended.
    #[test]
    fn a_signal_for_ssh_is_none_for_the_command() {
        let line = begun();
        let told = outcome(End::Signal(9), &format!("\n{} end 3\n", line.word));
        assert_eq!(line.judge(b"", told).unwrap().end, End::Exited(3));
        // Without the word nobody knows it, whatever `ssh` says, and also with a half one.
        for said in ["", "\nend 0\n", &format!("\n{} end 0", line.word)] {
            for end in [End::Signal(9), End::Exited(0), End::Stopped] {
                let error = line.judge(said.as_bytes(), outcome(end, said)).unwrap_err();
                assert_eq!(error.code(), Code::SandboxTeardown, "{said}");
            }
        }
    }
}
