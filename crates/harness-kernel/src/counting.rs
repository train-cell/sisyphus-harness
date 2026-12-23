//! Tokens are counted in a process of its own (plan 5.4, "isolated token workers"). A tokenizer file belongs to somebody
//! else. A few hundred bytes of it can hold a pattern that takes for ever or a rule that fills the memory, and a thread
//! cannot be stopped. So the kernel asks this process, and the process ends itself at its limits. The kernel goes on, says
//! why there is no count, and does not try that file again before somebody looks for the models again.
//!
//! It is this same program with another argument. It gets no environment, and it ends when the kernel does, however the
//! kernel ends: while it waits, the system closes its pipe, and while it works, it sees that it has another parent.

use harness_tokenizer::count::{Counted, Found, Here, ReadError, Reader, SearchError};
use nix::sys::resource::{UsageWho, getrusage};
use nix::sys::time::TimeValLike;
use nix::unistd::getppid;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// The argument that makes the program count.
pub const ARGUMENT: &str = "--count-tokens";
/// Processor time for one question, so that a busy computer changes nothing. The largest text that the kernel takes and
/// the largest known tokenizer need about one second together, and a client waits ten.
const COUNT_TIME: Duration = Duration::from_secs(5);
/// A search reads and hashes every tokenizer below a folder.
const SEARCH_TIME: Duration = Duration::from_secs(60);
/// Two loaded tokenizers of the largest size and a third one that is being read need about half of it.
const MOST_MEMORY: u64 = 2 << 30;
/// How often a running question is looked at.
const LOOK: Duration = Duration::from_millis(5);
const LONGEST_ANSWER: u64 = 64 << 20;
const TOO_SLOW: i32 = 71;
const TOO_LARGE: i32 = 72;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Question {
    Search {
        root: PathBuf,
    },
    Count {
        path: PathBuf,
        sha256: String,
        texts: Vec<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reply {
    Found(Found),
    Counted(Vec<Counted>),
    /// The folder cannot be searched.
    NoFolder,
    Failed(String),
}

/// The side of the kernel. One question at a time: the others wait, at most for the time of the one before them.
#[derive(Debug)]
pub struct CountProcess {
    program: PathBuf,
    running: Mutex<Option<Running>>,
    /// The digests of the tokenizers at which a process ended, with the reason.
    refused: Mutex<BTreeMap<String, String>>,
}

#[derive(Debug)]
struct Running {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

/// Why a process gave no answer.
enum Ended {
    /// It ended itself at a limit.
    AtLimit(&'static str),
    /// Somebody ended it, or it broke.
    Broken,
}

impl CountProcess {
    /// `program` is the kernel itself. The process starts with the first question.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            running: Mutex::default(),
            refused: Mutex::default(),
        }
    }

    /// The process that waits for a question now, if there is one.
    pub fn process_id(&self) -> Option<u32> {
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        running.as_ref().map(|process| process.child.id())
    }

    fn ask(&self, question: &Question) -> Result<Reply, String> {
        let mut line = serde_json::to_string(question)
            .map_err(|_| "the path cannot be written as text".to_owned())?;
        line.push('\n');
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        // A process that waited may have been ended by somebody. Then a new one gets the question, once.
        for _ in 0..2 {
            let mut process = match running.take() {
                Some(process) => process,
                None => {
                    Running::start(&self.program).map_err(|_| "the counting cannot be started")?
                }
            };
            match process.ask(&line) {
                Ok(reply) => {
                    *running = Some(process);
                    return Ok(reply);
                }
                Err(Ended::AtLimit(reason)) => return Err(reason.to_owned()),
                Err(Ended::Broken) => {}
            }
        }
        Err("the counting broke off with this file".to_owned())
    }
}

impl Reader for CountProcess {
    fn search(&self, root: &Path) -> Result<Found, ReadError> {
        let question = Question::Search {
            root: root.to_owned(),
        };
        match self.ask(&question).map_err(ReadError::Failed)? {
            Reply::Found(found) => {
                self.refused
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .clear();
                Ok(found)
            }
            Reply::NoFolder => Err(SearchError::Root.into()),
            Reply::Failed(reason) => Err(ReadError::Failed(reason)),
            Reply::Counted(_) => Err(ReadError::Failed("a search gave counts".to_owned())),
        }
    }

    fn count(&self, path: &Path, sha256: &str, texts: &[&str]) -> Result<Vec<Counted>, ReadError> {
        let refused = || self.refused.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(reason) = refused().get(sha256) {
            return Err(ReadError::Failed(reason.clone()));
        }
        let question = Question::Count {
            path: path.to_owned(),
            sha256: sha256.to_owned(),
            texts: texts.iter().map(|text| (*text).to_owned()).collect(),
        };
        match self.ask(&question) {
            Ok(Reply::Counted(counts)) => Ok(counts),
            Ok(Reply::Failed(reason)) => Err(ReadError::Failed(reason)),
            Ok(_) => Err(ReadError::Failed("a count gave no counts".to_owned())),
            Err(reason) => {
                refused().insert(sha256.to_owned(), reason.clone());
                Err(ReadError::Failed(reason))
            }
        }
    }
}

impl Running {
    fn start(program: &Path) -> std::io::Result<Self> {
        let mut child = Command::new(program)
            .arg(ARGUMENT)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        match (child.stdin.take(), child.stdout.take()) {
            (Some(input), Some(output)) => Ok(Self {
                child,
                input,
                output: BufReader::new(output),
            }),
            _ => Err(std::io::Error::other("the process has no pipes")),
        }
    }

    fn ask(&mut self, line: &str) -> Result<Reply, Ended> {
        let mut answer = Vec::new();
        let asked = self
            .input
            .write_all(line.as_bytes())
            .and_then(|()| self.input.flush())
            .and_then(|()| {
                Read::take(&mut self.output, LONGEST_ANSWER).read_until(b'\n', &mut answer)
            });
        if asked.is_ok()
            && answer.ends_with(b"\n")
            && let Ok(reply) = serde_json::from_slice(&answer)
        {
            return Ok(reply);
        }
        if answer.len() as u64 == LONGEST_ANSWER {
            return Err(Ended::AtLimit("the answer is too large"));
        }
        // Its output has ended or makes no sense, so it is over. Whoever still runs is ended by `drop`.
        match self.child.wait_timeout() {
            Some(TOO_SLOW) => Err(Ended::AtLimit("the tokenizer takes too long")),
            Some(TOO_LARGE) => Err(Ended::AtLimit("the tokenizer needs too much memory")),
            _ => Err(Ended::Broken),
        }
    }
}

/// The exit code of a process that is about to end.
trait WaitABit {
    fn wait_timeout(&mut self) -> Option<i32>;
}

impl WaitABit for Child {
    fn wait_timeout(&mut self) -> Option<i32> {
        for _ in 0..200 {
            match self.try_wait() {
                Ok(Some(status)) => return status.code(),
                Ok(None) => std::thread::sleep(LOOK),
                Err(_) => return None,
            }
        }
        None
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // intentionally ignored: a process that has ended already cannot be ended again, and then `wait` only collects it.
        let _ = self.child.kill().and_then(|()| self.child.wait());
    }
}

/// The side of the process: answers questions until its input ends. The return value is its exit code.
#[must_use]
pub fn serve() -> i32 {
    let here = Here::default();
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(question) = line.map_err(drop).and_then(|line| read(&line)) else {
            return 1;
        };
        let reply = within_limits(&question, || answer(&here, &question));
        let Ok(mut text) = serde_json::to_string(&reply) else {
            return 1;
        };
        text.push('\n');
        // The kernel is gone when nobody reads.
        if output
            .write_all(text.as_bytes())
            .and_then(|()| output.flush())
            .is_err()
        {
            return 1;
        }
    }
    0
}

fn read(line: &str) -> Result<Question, ()> {
    serde_json::from_str(line).map_err(drop)
}

fn answer(here: &Here, question: &Question) -> Reply {
    let failed = |error| match error {
        ReadError::Search(SearchError::Root) => Reply::NoFolder,
        ReadError::Failed(reason) => Reply::Failed(reason),
    };
    match question {
        Question::Search { root } => here.search(root).map_or_else(failed, Reply::Found),
        Question::Count {
            path,
            sha256,
            texts,
        } => {
            let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
            here.count(path, sha256, &texts)
                .map_or_else(failed, Reply::Counted)
        }
    }
}

/// Does the work while a second thread looks at the time and the memory, and ends the process at a limit.
fn within_limits<T>(question: &Question, work: impl FnOnce() -> T) -> T {
    let most = match question {
        Question::Search { .. } => SEARCH_TIME,
        Question::Count { .. } => COUNT_TIME,
    };
    let began = used().0;
    let kernel = getppid();
    let (done, over) = mpsc::channel::<()>();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            while over.recv_timeout(LOOK) == Err(RecvTimeoutError::Timeout) {
                if getppid() != kernel {
                    std::process::exit(1);
                }
                let (time, memory) = used();
                if memory > MOST_MEMORY {
                    std::process::exit(TOO_LARGE);
                }
                if time.saturating_sub(began) > most {
                    std::process::exit(TOO_SLOW);
                }
            }
        });
        let result = work();
        drop(done);
        result
    })
}

/// The processor time of this process, and the most memory that it ever had, in bytes.
fn used() -> (Duration, u64) {
    let Ok(usage) = getrusage(UsageWho::RUSAGE_SELF) else {
        // Without a look there is no limit, so this counts as one that was passed.
        return (Duration::MAX, u64::MAX);
    };
    let time = (usage.user_time() + usage.system_time()).num_milliseconds();
    let unit = if cfg!(target_vendor = "apple") {
        1
    } else {
        1024
    };
    (
        Duration::from_millis(u64::try_from(time).unwrap_or(0)),
        u64::try_from(usage.max_rss()).unwrap_or(0) * unit,
    )
}
