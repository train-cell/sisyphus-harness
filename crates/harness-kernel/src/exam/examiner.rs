//! The examiner, a program of its own (plan Appendix J2, "Proof"; decision D15). It makes the exercises from a seed and judges what came
//! back with programs, never with a model. One start answers one question: one JSON document goes in, one comes out, both have an end.
//!
//! The seed goes to it over its input, because every process of the user can read the arguments of the others. Nothing of what it
//! says on its error output is kept: it could tell a solution.

use crate::ability::Policy;
use crate::app::App;
use crate::errors::{KernelError, short};
use crate::exam::place::Place;
use crate::places::real_or_new;
use harness_ledger::runs;
use harness_trust::paths::holds_a_home;
use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// More than any exercise has.
const MOST_BYTES: u64 = 4 << 20;
/// How often somebody looks whether the kernel stops.
const TICK: Duration = Duration::from_millis(50);
/// The program below the folder of the installation, and the Python that it runs in.
const PROGRAM: &str = "python/harness_eval/ability/__main__.py";
const PYTHON: &str = ".venv/bin/python";
/// It starts the program without the folder in which the packages lie: a run may write beside those of the judges.
const ALONE: &str = "python/harness_eval/alone.py";
/// Below a checkout: the folder with one folder of programs for each way to build.
const BUILDS: &str = ".cache/target";
/// Where the tools of the judges are when the search path of the owner does not name them.
const TOOLS: [&str; 4] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

/// What somebody wants from it.
#[derive(Debug, Clone, Copy)]
pub enum Question {
    /// The kinds of exercises, after it has judged one of each language: whether that works here at all.
    Check,
    Suite,
    Exercise,
    Grade,
}

impl Question {
    const fn name(self) -> &'static str {
        match self {
            Self::Check => "check",
            Self::Suite => "suite",
            Self::Exercise => "exercise",
            Self::Grade => "grade",
        }
    }

    /// Longer than all limits that the judges have for the programs which they start, so that they end those themselves.
    const fn limit(self) -> Duration {
        Duration::from_secs(match self {
            Self::Check | Self::Grade => 900,
            Self::Suite | Self::Exercise => 120,
        })
    }
}

/// Nobody could judge. That says nothing about the model.
pub fn unmeasured(why: &str) -> KernelError {
    KernelError::new(-32005, "ERR_ABILITY_UNMEASURED", why)
}

/// Asks the examiner of this installation. Its exercises have to be those that the rules of this kernel name.
pub fn ask(
    app: &App,
    policy: &Policy,
    seed: &str,
    question: Question,
    more: Value,
) -> Result<Value, KernelError> {
    let Some(root) = std::env::current_exe()
        .ok()
        .and_then(|own| installation(&own))
    else {
        return Err(unmeasured(
            "the program that judges the exercises is not there. In a checkout: scripts/setup.sh",
        ));
    };
    let mut asked = more;
    asked["do"] = json!(question.name());
    asked["seed"] = json!(seed);
    let place = Place::new(&app.home)
        .map_err(|error| unmeasured(&format!("there is no place to judge: {}", error.kind())))?;
    let mut command = Command::new(root.join(PYTHON));
    command
        .args(["-I", "-S", "-B"])
        .args(["-X", "pycache_prefix=/dev/null", "-X", "utf8"])
        .arg(root.join(ALONE))
        .arg("harness_eval.ability")
        .current_dir("/")
        .env_clear()
        .env("PATH", search_path(app)?)
        .env("HOME", place.path())
        .env("TMPDIR", place.path())
        .env("LC_ALL", "C.UTF-8");
    let told = talk(command, asked.to_string(), question.limit(), &|| {
        app.stopping()
    });
    if app.stopping() {
        place.leave();
    } else {
        drop(place);
    }
    let text = told?;
    let said: Value = serde_json::from_slice(&text)
        .map_err(|_| unmeasured("the program that judges the exercises gave no answer"))?;
    if said["suite"] != json!(policy.suite) {
        return Err(unmeasured(
            "the exercises are not the ones that this kernel knows. Build it again",
        ));
    }
    if let Some(answer) = said.get("ok") {
        return Ok(answer.clone());
    }
    let detail = short(said["detail"].as_str().unwrap_or("it did not say why"));
    Err(unmeasured(&format!(
        "the work could not be judged: {detail}"
    )))
}

/// The folder of the installation that this program belongs to: the checkout for a build in `.cache/target/<profile>`, else the folder
/// above `bin`. Its own path says which of the two it is, and only that one counts: what lies further up belongs to somebody else.
fn installation(own: &Path) -> Option<PathBuf> {
    let own = own.canonicalize().ok()?;
    let folder = own.parent()?;
    let is_build = folder.parent().is_some_and(|above| above.ends_with(BUILDS));
    let root = folder.join(if is_build { "../../.." } else { ".." });
    let root = root.canonicalize().ok()?;
    let is_whole = root.join(PROGRAM).is_file() && root.join(PYTHON).is_file();
    is_whole.then_some(root)
}

/// The search path with which the owner has started the kernel, without the folders of projects: a model that works in one could put a
/// `node` there that finds everything right.
fn search_path(app: &App) -> Result<String, KernelError> {
    let mut closed = vec![real_or_new(app.home.root())];
    for folder in runs::folders_of_projects(&app.ledger)? {
        let folder = real_or_new(Path::new(&folder));
        if folder.is_absolute() && !holds_a_home(&folder) {
            closed.push(folder);
        }
    }
    let given = std::env::var_os("PATH").unwrap_or_default();
    let mut path: Vec<String> = Vec::new();
    for folder in std::env::split_paths(&given).chain(TOOLS.map(PathBuf::from)) {
        // A relative folder means another one wherever a program looks.
        let real = folder.is_absolute().then(|| folder.canonicalize().ok());
        let Some(real) = real.flatten() else { continue };
        let Some(text) = real.to_str() else { continue };
        let is_open = !closed.iter().any(|place| real.starts_with(place));
        if is_open && !text.contains(':') && !path.iter().any(|known| known == text) {
            path.push(text.to_owned());
        }
    }
    Ok(path.join(":"))
}

/// Starts the program, tells it one document and reads one.
fn talk(
    mut command: Command,
    question: String,
    limit: Duration,
    stops: &dyn Fn() -> bool,
) -> Result<Vec<u8>, KernelError> {
    let end = Instant::now() + limit;
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|error| unmeasured(&format!("the examiner did not start: {}", error.kind())))?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(end_of(&mut child, "the examiner has no input or no output"));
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
                return Err(end_of(&mut child, "the answer of the examiner broke off"));
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        if stops() {
            // It is not ended here. It ends by itself soon, and then it has ended the programs that it judges, which nobody else would.
            return Err(unmeasured("the kernel stops"));
        }
        if Instant::now() >= end {
            return Err(end_of(&mut child, "the examiner did not come to its end"));
        }
    };
    if text.len() as u64 > MOST_BYTES {
        return Err(end_of(&mut child, "the examiner said too much"));
    }
    // It has closed its output, so it is at its end or it hangs.
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(text),
            Ok(Some(_)) => {
                return Err(unmeasured(
                    "the examiner broke off in the middle of its work",
                ));
            }
            Ok(None) if Instant::now() < end => std::thread::sleep(TICK),
            _ => return Err(end_of(&mut child, "the examiner did not come to its end")),
        }
    }
}

/// Ends the examiner with its group. Nobody has waited for it yet, so its number still belongs to it.
fn end_of(child: &mut Child, why: &str) -> KernelError {
    if let Ok(leader) = i32::try_from(child.id()) {
        // intentionally ignored: a group that has ended already is what this wants
        let _ = killpg(Pid::from_raw(leader), Signal::SIGKILL);
    }
    // intentionally ignored: it is ended, and there is nothing more to say about it
    let _ = child.wait();
    unmeasured(why)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What comes of a program that does this, with so many milliseconds.
    fn told(script: &str, question: &str, limit_ms: u64) -> Result<String, String> {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        let limit = Duration::from_millis(limit_ms);
        talk(command, question.to_owned(), limit, &|| false)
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
            ("printf '{\"ok\"'; exit 3", "", "broke off"),
            ("printf '{\"ok\": 1}'; kill -9 $$", "", "broke off"),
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
        let error = talk(command, String::new(), Duration::from_secs(600), &|| true).unwrap_err();
        assert!(error.message.contains("the kernel stops"));
        let end = begun + Duration::from_secs(60);
        while !mark.exists() {
            assert!(Instant::now() < end, "the examiner was ended");
            std::thread::sleep(TICK);
        }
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
            installation(&root.join(path))
        };
        // Without the examiner itself there is none.
        assert_eq!(own("bin/harness-kernel"), None);
        put(PROGRAM);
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
        assert_eq!(installation(&root.join("nowhere/harness-kernel")), None);
        // One of a checkout takes no other one, also when that of the checkout is gone.
        put(".cache/target/.venv/bin/python");
        put(&format!(".cache/target/{PROGRAM}"));
        std::fs::remove_file(root.join(PROGRAM)).unwrap();
        assert_eq!(own(".cache/target/debug/harness-kernel"), None);
    }
}
