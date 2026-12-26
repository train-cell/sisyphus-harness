//! Programs of our own that judge something: the examiner of the models (`exam/examiner.rs`, plan Appendix J2), the gate of a change
//! (`gate.rs`, plan §10.3) and the kit for plugins (`kit.rs`, plan §12). They belong to the installation of this kernel, and nobody can
//! name another one.
//!
//! One start answers one question: one JSON document goes in, one comes out, both have an end. The question goes over the input, because
//! every process of the user can read the arguments of the others. Nothing of what the program says on its error output is kept: it could
//! tell a solution.

pub mod place;

use crate::app::App;
use crate::errors::KernelError;
use nix::sys::signal::{Signal, kill, killpg};
use nix::unistd::Pid;
use place::Place;
use serde_json::Value;
use std::io::{Read, Write};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// More than any question or answer has.
const MOST_BYTES: u64 = 4 << 20;
/// How often somebody looks whether the kernel stops.
const TICK: Duration = Duration::from_millis(50);
/// The Python and the Node of the installation. `scripts/setup.sh` makes both, and the search path of a caller names neither.
const PYTHON: &str = ".venv/bin/python";
const NODE: &str = ".venv/bin/node";
/// It starts a program without the folder in which the packages lie: a run may write beside those of the judges.
const ALONE: &str = "python/harness_eval/alone.py";
/// Below a checkout: the folder with one folder of programs for each way to build.
const BUILDS: &str = ".cache/target";
/// So long a program that is told to end may work on: it ends what it has started, and only it knows all of that.
const GRACE: Duration = Duration::from_secs(90);

/// What starts a program.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Starts {
    /// Python, with the name of the module.
    Python(&'static str),
    /// Node, with the file itself.
    Node,
}

/// Why nobody waits for an answer any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Over {
    /// The program is left alone. It ends by itself soon, and then it has ended the programs that it judges, which nobody else would.
    KernelStops,
    /// Whoever has asked is gone. The program is told to end.
    NobodyAsks,
}

/// One of the programs.
#[derive(Debug, Clone, Copy)]
pub struct Program {
    /// Its file below the folder of the installation.
    pub file: &'static str,
    pub starts: Starts,
    /// What a person calls it.
    pub who: &'static str,
    /// The code of an error that means that there is no answer.
    pub code: &'static str,
}

impl Program {
    /// There is no answer, and that says nothing about what was asked.
    #[must_use]
    pub fn silent(&self, why: &str) -> KernelError {
        KernelError::new(-32005, self.code, why)
    }

    /// The folder of this installation.
    pub fn root(&self) -> Result<PathBuf, KernelError> {
        let own = std::env::current_exe().ok();
        own.and_then(|own| installation(&own, self.file, self.starts))
            .ok_or_else(|| {
                self.silent(&format!(
                    "{} is not there. In a checkout: scripts/setup.sh",
                    self.who
                ))
            })
    }

    /// The Node of this installation: what `scripts/setup.sh` has linked, because a sandbox reads no folder of the installation.
    pub fn node(&self) -> Result<PathBuf, KernelError> {
        let linked = self.root()?.join(NODE);
        let node = std::fs::read_link(&linked).unwrap_or(linked);
        if node.is_absolute() && node.is_file() {
            return Ok(node);
        }
        Err(self
            .silent("the Node of this installation is not there. In a checkout: scripts/setup.sh"))
    }

    /// Starts the program of this installation and asks it one thing. `path` is where it finds other programs, for one that needs any.
    pub fn ask(
        &self,
        app: &App,
        question: &Value,
        path: &str,
        limit: Duration,
    ) -> Result<Value, KernelError> {
        let place = Place::new(&app.home).map_err(|error| self.no_place(&error))?;
        let over = || app.stopping().then_some(Over::KernelStops);
        self.ask_in(place, question, path, limit, &over)
    }

    pub fn no_place(&self, error: &std::io::Error) -> KernelError {
        self.silent(&format!("there is no place to judge: {}", error.kind()))
    }

    /// `ask`, in a folder that the caller has prepared. `over` says when nobody waits any more.
    pub fn ask_in(
        &self,
        place: Place,
        question: &Value,
        path: &str,
        limit: Duration,
        over: &dyn Fn() -> Option<Over>,
    ) -> Result<Value, KernelError> {
        let root = self.root()?;
        let mut command = match self.starts {
            Starts::Python(module) => {
                let mut command = Command::new(root.join(PYTHON));
                command
                    .args(["-I", "-S", "-B"])
                    .args(["-X", "pycache_prefix=/dev/null", "-X", "utf8"])
                    .arg(root.join(ALONE))
                    .arg(module);
                command
            }
            Starts::Node => {
                let mut command = Command::new(root.join(NODE));
                command.arg(root.join(self.file));
                command
            }
        };
        command
            .current_dir("/")
            .env_clear()
            .env("PATH", path)
            .env("HOME", place.path())
            .env("TMPDIR", place.path())
            .env("LC_ALL", "C.UTF-8");
        let told = self.talk(command, question.to_string(), limit, over);
        if over() == Some(Over::KernelStops) {
            place.leave();
        } else {
            drop(place);
        }
        serde_json::from_slice(&told?)
            .map_err(|_| self.silent(&format!("{} gave no answer", self.who)))
    }

    /// Starts the program, tells it one document and reads one.
    fn talk(
        &self,
        mut command: Command,
        question: String,
        limit: Duration,
        over: &dyn Fn() -> Option<Over>,
    ) -> Result<Vec<u8>, KernelError> {
        let end = Instant::now() + limit;
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|error| {
                self.silent(&format!("{} did not start: {}", self.who, error.kind()))
            })?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(self.end_of(&mut child, "has no input or no output"));
        };
        // A program that does not read, or that says nothing, blocks its own thread and not this one.
        std::thread::spawn(move || {
            // intentionally ignored: who does not read the question gives no answer, and that is told below
            let _ = stdin.write_all(question.as_bytes());
        });
        let (sender, answers) = mpsc::channel();
        std::thread::spawn(move || {
            let mut text = Vec::new();
            let read = stdout.take(MOST_BYTES + 1).read_to_end(&mut text);
            // intentionally ignored: nobody waits any more when the kernel stops
            let _ = sender.send(read.map(|_| text));
        });
        let text = loop {
            match answers.recv_timeout(TICK) {
                Ok(Ok(text)) => break text,
                Ok(Err(_)) | Err(RecvTimeoutError::Disconnected) => {
                    return Err(self.end_of(&mut child, "broke off in the middle of its answer"));
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            match over() {
                None => {}
                Some(Over::KernelStops) => return Err(self.silent("the kernel stops")),
                Some(Over::NobodyAsks) => {
                    self.tell_to_end(&mut child);
                    return Err(self.end_of(&mut child, "was told to end"));
                }
            }
            if Instant::now() >= end {
                return Err(self.end_of(&mut child, "did not come to its end"));
            }
        };
        if text.len() as u64 > MOST_BYTES {
            return Err(self.end_of(&mut child, "said too much"));
        }
        // It has closed its output, so it is at its end or it hangs.
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(text),
                Ok(Some(status)) => {
                    let how = match status.signal() {
                        Some(signal) => format!("signal {signal}"),
                        None => format!("status {}", status.code().unwrap_or_default()),
                    };
                    return Err(self.silent(&format!(
                        "{} broke off in the middle of its work ({how})",
                        self.who
                    )));
                }
                Ok(None) if Instant::now() < end => std::thread::sleep(TICK),
                _ => return Err(self.end_of(&mut child, "did not come to its end")),
            }
        }
    }

    /// Asks the program to end, and waits for that a while. Only it can end the kernel that it has started, and what that has started.
    fn tell_to_end(&self, child: &mut Child) {
        let Ok(leader) = i32::try_from(child.id()) else {
            return;
        };
        // intentionally ignored: one that has ended already is what this wants
        let _ = kill(Pid::from_raw(leader), Signal::SIGTERM);
        let end = Instant::now() + GRACE;
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < end {
            std::thread::sleep(TICK);
        }
    }

    /// Ends the program with its group. Nobody has waited for it yet, so its number still belongs to it.
    fn end_of(&self, child: &mut Child, why: &str) -> KernelError {
        if let Ok(leader) = i32::try_from(child.id()) {
            // intentionally ignored: a group that has ended already is what this wants
            let _ = killpg(Pid::from_raw(leader), Signal::SIGKILL);
        }
        // intentionally ignored: it is ended, and there is nothing more to say about it
        let _ = child.wait();
        self.silent(&format!("{} {why}", self.who))
    }
}

/// The folder of the installation that this program belongs to: the checkout for a build in `.cache/target/<profile>`, else the folder
/// above `bin`. Its own path says which of the two it is, and only that one counts: what lies further up belongs to somebody else.
fn installation(own: &Path, program: &str, starts: Starts) -> Option<PathBuf> {
    let own = own.canonicalize().ok()?;
    let folder = own.parent()?;
    let is_build = folder.parent().is_some_and(|above| above.ends_with(BUILDS));
    let root = folder.join(if is_build { "../../.." } else { ".." });
    let root = root.canonicalize().ok()?;
    let starter = match starts {
        Starts::Python(_) => PYTHON,
        Starts::Node => NODE,
    };
    let is_whole = root.join(program).is_file() && root.join(starter).is_file();
    is_whole.then_some(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROGRAM: Program = Program {
        file: "python/harness_eval/ability/__main__.py",
        starts: Starts::Python("harness_eval.ability"),
        who: "the examiner",
        code: "ERR_ABILITY_UNMEASURED",
    };

    /// What comes of a program that does this, with so many milliseconds.
    fn told(script: &str, question: &str, limit_ms: u64) -> Result<String, String> {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        let limit = Duration::from_millis(limit_ms);
        PROGRAM
            .talk(command, question.to_owned(), limit, &|| None)
            .map(|text| String::from_utf8(text).unwrap())
            .map_err(|error| {
                assert_eq!(error.code, "ERR_ABILITY_UNMEASURED");
                error.message
            })
    }

    /// Longer than any of these programs needs on a busy computer.
    const LONG: u64 = 60_000;

    fn is_alive(pid: i32) -> bool {
        nix::sys::signal::kill(Pid::from_raw(pid), None).is_ok()
    }

    #[test]
    fn a_whole_answer_comes_back_whatever_is_said_beside_it() {
        assert_eq!(
            told("cat; echo a solution >&2", "ερώτηση", LONG),
            Ok("ερώτηση".into())
        );
        // More than a pipe holds, in both directions.
        let long = "λ".repeat(1 << 20);
        assert_eq!(told("cat", &long, LONG), Ok(long));
    }

    #[test]
    fn an_examiner_that_breaks_off_or_says_too_much_has_no_answer() {
        let long = "λ".repeat(1 << 20);
        for (script, question, why) in [
            (
                "printf '{\"ok\"'; exit 3",
                "",
                "broke off in the middle of its work (status 3)",
            ),
            (
                "printf '{\"ok\": 1}'; kill -9 $$",
                "",
                "broke off in the middle of its work (signal 9)",
            ),
            ("exec cat /dev/zero", "", "too much"),
            // It hears nothing and says nothing, and the question is longer than the pipe.
            ("exit 1", &long, "broke off"),
        ] {
            let said = told(script, question, LONG).unwrap_err();
            assert!(said.contains(why), "{script}: {said}");
        }
    }

    #[test]
    fn an_examiner_that_hangs_is_ended_with_all_that_it_started() {
        let folder = tempfile::tempdir().unwrap();
        for (name, rest) in [("silent", "wait"), ("closed", "exec >&-; wait")] {
            let list = folder.path().join(name);
            let words = format!(
                "sleep 600 >&- & echo $$ $! > {0}.part; mv {0}.part {0}; {rest}",
                list.display(),
            );
            let said = told(&words, "", 3_000).unwrap_err();
            assert!(said.contains("did not come to its end"), "{name}: {said}");
            let text = std::fs::read_to_string(&list).unwrap();
            let pids: Vec<i32> = text
                .split_whitespace()
                .map(|pid| pid.parse().unwrap())
                .collect();
            assert_eq!(pids.len(), 2);
            let end = Instant::now() + Duration::from_secs(30);
            while pids.iter().any(|pid| is_alive(*pid)) {
                assert!(Instant::now() < end, "{name}: {pids:?} still run");
                std::thread::sleep(TICK);
            }
        }
    }

    /// Only the examiner can end what it judges, so it is left to do that.
    #[test]
    fn a_kernel_that_stops_waits_for_nobody_and_ends_nobody() {
        let folder = tempfile::tempdir().unwrap();
        let mark = folder.path().join("ended by itself");
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &format!("sleep 1; : > '{}'", mark.display())]);
        let begun = Instant::now();
        let error = PROGRAM
            .talk(command, String::new(), Duration::from_secs(600), &|| {
                Some(Over::KernelStops)
            })
            .unwrap_err();
        assert!(error.message.contains("the kernel stops"));
        let end = begun + Duration::from_secs(60);
        while !mark.exists() {
            assert!(Instant::now() < end, "the examiner was ended");
            std::thread::sleep(TICK);
        }
    }

    /// It ends what it has started before it goes. One that does not hear is ended after a while, like one that hangs.
    #[test]
    fn a_program_that_nobody_waits_for_is_told_to_end_first() {
        let folder = tempfile::tempdir().unwrap();
        let (begun, mark) = (folder.path().join("begun"), folder.path().join("ended"));
        let mut command = Command::new("/bin/sh");
        let words = format!(
            "trap 'sleep 1; : > \"{}\"; exit 3' TERM; : > '{}'; while :; do sleep 0.1; done",
            mark.display(),
            begun.display(),
        );
        command.args(["-c", &words]);
        let over = || begun.exists().then_some(Over::NobodyAsks);
        let error = PROGRAM
            .talk(command, String::new(), Duration::from_secs(600), &over)
            .unwrap_err();
        assert!(error.message.contains("was told to end"), "{error:?}");
        assert!(mark.exists(), "it had no time to end what it has started");
    }

    #[test]
    fn only_the_two_fixed_places_have_an_examiner() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        let put = |path: &str| {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        };
        put(".venv/bin/python");
        let own = |path: &str| {
            put(path);
            installation(&root.join(path), PROGRAM.file, PROGRAM.starts)
        };
        // Without the examiner itself there is none.
        assert_eq!(own("bin/harness-kernel"), None);
        put(PROGRAM.file);
        assert_eq!(own("bin/harness-kernel"), Some(root.clone()));
        assert_eq!(
            own(".cache/target/debug/harness-kernel"),
            Some(root.clone())
        );
        for other in [
            "harness-kernel",
            "a/b/harness-kernel",
            "a/b/c/harness-kernel",
            "a/b/c/d/harness-kernel",
            "cache/target/debug/harness-kernel",
            ".cache/target/harness-kernel",
        ] {
            assert_eq!(own(other), None, "{other}");
        }
        assert_eq!(
            installation(
                &root.join("nowhere/harness-kernel"),
                PROGRAM.file,
                PROGRAM.starts
            ),
            None
        );
        // Each program needs what starts it, and nothing else.
        let kernel = root.join("bin/harness-kernel");
        assert_eq!(installation(&kernel, PROGRAM.file, Starts::Node), None);
        put(".venv/bin/node");
        assert_eq!(
            installation(&kernel, PROGRAM.file, Starts::Node),
            Some(root.clone())
        );
        // One of a checkout takes no other one, also when that of the checkout is gone.
        put(".cache/target/.venv/bin/python");
        put(&format!(".cache/target/{}", PROGRAM.file));
        std::fs::remove_file(root.join(PROGRAM.file)).unwrap();
        assert_eq!(own(".cache/target/debug/harness-kernel"), None);
    }
}
