//! Tokens are counted in a process of its own (plan 5.4, "isolated token workers"). A tokenizer file belongs to somebody
//! else. A few hundred bytes of it can hold a pattern that takes for ever or a rule that fills the memory, and a thread
//! cannot be stopped. So the kernel asks this process, and the process ends itself at its limits. The kernel goes on, says
//! why there is no count, and does not try that file again before somebody looks for the models again.
//!
//! It is this same program with another argument. It gets no environment, and it ends when the kernel does, however the
//! kernel ends: while it waits, the system closes its pipe, and while it works, it sees that it has another parent.
//!
//! The kernel does not count on these limits. Whoever asks waits for a turn and for the answer only so long, also when the
//! process stands still, and then the kernel ends it. The kernel ends nothing but its own child, by the handle of that child.
//!
//! Long outputs of tools are shortened in the same way (plan 8.4), because their text also belongs to somebody else. Each one has
//! a process of its own, so nobody who counts waits for it, and its memory is given back at once.
//!
//! What this does not do: the process has the rights of the user. Its limits help against a hostile file, and not against a
//! file that takes the process over by a fault of the library. For that it has to run in the sandbox (plan 5.4, Appendix B).

use harness_tokenizer::count::{Counted, Found, Here, ReadError, Reader, SearchError};
use harness_tokenizer::filters::Filtered;
use harness_trust::sandbox::only_streams;
use nix::sys::resource::{UsageWho, getrusage};
use nix::sys::time::TimeValLike;
use nix::unistd::{Pid, getppid};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

/// The argument that makes the program count.
pub const ARGUMENT: &str = "--count-tokens";
/// Processor time for one question, so that a busy computer changes nothing. The largest text that the kernel takes and
/// the largest known tokenizer need about one second together, and a client waits ten.
const COUNT_TIME: Duration = Duration::from_secs(5);
/// On a busy computer the clock is faster than that. Shortly before nobody waits any longer, a file that has needed twice the
/// time of the largest known one is to blame, and not the computer. Else it would hold everybody again at each count.
const COUNT_CLOCK: Duration = Duration::from_secs(8);
const KNOWN_TIME: Duration = Duration::from_secs(2);
/// So long a question waits for its turn: a little longer than the one before it may take.
const TURN: Duration = Duration::from_secs(6);
/// So long whoever asks waits in all. A client waits ten seconds, and it has to hear why there is no count.
const ANSWER_TIME: Duration = Duration::from_secs(9);
/// A search reads and hashes every tokenizer below a folder.
const SEARCH_TIME: Duration = Duration::from_secs(60);
/// The same search by the clock, on a busy computer or a slow disk.
const SEARCH_ANSWER_TIME: Duration = Duration::from_secs(120);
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
    Filter {
        output: String,
        room: usize,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reply {
    Found(Found),
    Counted(Vec<Counted>),
    Filtered(Filtered),
    /// The folder cannot be searched.
    NoFolder,
    Failed(String),
}

/// The side of the kernel. One count at a time, and one search at a time beside it.
#[derive(Debug)]
pub struct CountProcess {
    program: PathBuf,
    /// The process that counts. It stays, because it keeps the tokenizers that it has loaded.
    counting: Mutex<Option<Running>>,
    /// A search may take a minute, so it has a process of its own, and nobody who counts waits for it.
    searching: Mutex<()>,
    /// One output at a time is shortened, beside both.
    shortening: Mutex<()>,
    /// The digests of the tokenizers at which a process ended, with the reason.
    refused: Mutex<BTreeMap<String, String>>,
    /// The same for outputs. An output can be the text of a tokenizer file, and then both have one digest.
    refused_outputs: Mutex<BTreeMap<String, String>>,
}

type Pipes = (ChildStdin, BufReader<ChildStdout>);

#[derive(Debug)]
struct Running {
    child: Child,
    /// They are away while a question is asked, and stay away when it got no answer.
    pipes: Option<Pipes>,
}

/// Why a process gave no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ended {
    /// It ended itself at a limit.
    TooSlow,
    TooLarge,
    /// Its answer has no end.
    TooLong,
    /// Somebody ended it, or it broke.
    Broken,
    /// It is still there, or it stands still, and nobody waits any longer.
    Late,
    NotStarted,
}

impl Ended {
    /// The reason for people. `what` is the search or the tokenizer.
    fn reason(self, what: &str) -> String {
        match self {
            Self::TooSlow => format!("{what} takes too long"),
            Self::TooLarge => format!("{what} needs too much memory"),
            Self::TooLong => format!("{what} gives an answer that is too large"),
            Self::Broken => format!("the counting broke off with {what}"),
            Self::Late => "the counting gave no answer in time".to_owned(),
            Self::NotStarted => "the counting cannot be started".to_owned(),
        }
    }
}

const TOKENIZER: &str = "the tokenizer";
const SEARCH: &str = "the search";
const OUTPUT: &str = "the output";

impl CountProcess {
    /// `program` is the kernel itself. The process starts with the first question.
    #[must_use]
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            counting: Mutex::default(),
            searching: Mutex::default(),
            shortening: Mutex::default(),
            refused: Mutex::default(),
            refused_outputs: Mutex::default(),
        }
    }

    /// The process that waits for a text now, if there is one.
    pub fn process_id(&self) -> Option<u32> {
        let running = self.counting.lock().unwrap_or_else(PoisonError::into_inner);
        running.as_ref().map(|process| process.child.id())
    }

    fn refused(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.refused.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn refused_outputs(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        let refused = self.refused_outputs.lock();
        refused.unwrap_or_else(PoisonError::into_inner)
    }

    /// Asks the process that counts. A reason that lies in the file is kept, and the file is not tried again.
    fn ask(&self, question: &Question, sha256: &str) -> Result<Reply, String> {
        let line = line_of(question)?;
        let began = Instant::now();
        let mut running =
            turn(&self.counting, TURN).ok_or("the texts of others are being counted now")?;
        // Who waited behind the first one with this file does not try it again.
        if let Some(reason) = self.refused().get(sha256) {
            return Err(reason.clone());
        }
        let mut ended = Ended::Broken;
        for _ in 0..2 {
            let (mut process, is_new) = match running.take() {
                Some(process) => (process, false),
                None => (
                    Running::start(&self.program).map_err(|ended| ended.reason(TOKENIZER))?,
                    true,
                ),
            };
            ended = match process.ask(&line, ANSWER_TIME.saturating_sub(began.elapsed())) {
                Ok(reply) => {
                    *running = Some(process);
                    return Ok(reply);
                }
                Err(ended) => ended,
            };
            match ended {
                // A process that waited may have been ended by somebody.
                Ended::Broken => {}
                // The memory is also that of the files before this one. A new process says whether it is this one.
                Ended::TooLarge if !is_new => {}
                Ended::Late | Ended::NotStarted => return Err(ended.reason(TOKENIZER)),
                Ended::TooSlow | Ended::TooLarge | Ended::TooLong => break,
            }
        }
        let reason = ended.reason(TOKENIZER);
        self.refused().insert(sha256.to_owned(), reason.clone());
        Err(reason)
    }

    /// Asks a new process, which ends afterwards.
    fn ask_once(&self, line: &str, most: Duration) -> Result<Reply, Ended> {
        Running::start(&self.program)?.ask(line, most)
    }

    /// Shortens one output. A reason that lies in the output is kept, and it is not tried again. The question comes after the turn,
    /// because it can have six times the size of the output, and many may wait.
    fn shorten(&self, sha256: &str, output: &str, room: usize) -> Result<Reply, String> {
        let began = Instant::now();
        let _turn = turn(&self.shortening, TURN).ok_or("another output is being shortened now")?;
        if let Some(reason) = self.refused_outputs().get(sha256) {
            return Err(reason.clone());
        }
        let line = line_of(&Question::Filter {
            output: output.to_owned(),
            room,
        })?;
        let most = ANSWER_TIME.saturating_sub(began.elapsed());
        self.ask_once(&line, most).map_err(|ended| {
            let reason = ended.reason(OUTPUT);
            if matches!(ended, Ended::TooSlow | Ended::TooLarge | Ended::TooLong) {
                let mut refused = self.refused_outputs();
                refused.insert(sha256.to_owned(), reason.clone());
            }
            reason
        })
    }
}

fn line_of(question: &Question) -> Result<String, String> {
    let mut line = serde_json::to_string(question)
        .map_err(|_| "the path cannot be written as text".to_owned())?;
    line.push('\n');
    Ok(line)
}

/// The lock, when it gets free in this time.
fn turn<T>(lock: &Mutex<T>, most: Duration) -> Option<MutexGuard<'_, T>> {
    let began = Instant::now();
    loop {
        match lock.try_lock() {
            Ok(guard) => return Some(guard),
            Err(TryLockError::Poisoned(broken)) => return Some(broken.into_inner()),
            Err(TryLockError::WouldBlock) if began.elapsed() < most => std::thread::sleep(LOOK),
            Err(TryLockError::WouldBlock) => return None,
        }
    }
}

impl Reader for CountProcess {
    fn search(&self, root: &Path) -> Result<Found, ReadError> {
        let question = Question::Search {
            root: root.to_owned(),
        };
        let line = line_of(&question).map_err(ReadError::Failed)?;
        let _turn = turn(&self.searching, SEARCH_ANSWER_TIME)
            .ok_or_else(|| ReadError::Failed("another search is still running".to_owned()))?;
        let reply = self.ask_once(&line, SEARCH_ANSWER_TIME);
        match reply.map_err(|ended| ReadError::Failed(ended.reason(SEARCH)))? {
            Reply::Found(found) => {
                self.refused().clear();
                Ok(found)
            }
            Reply::NoFolder => Err(SearchError::Root.into()),
            Reply::Failed(reason) => Err(ReadError::Failed(reason)),
            _ => Err(ReadError::Failed("a search gave no models".to_owned())),
        }
    }

    fn count(&self, path: &Path, sha256: &str, texts: &[&str]) -> Result<Vec<Counted>, ReadError> {
        // Without a turn, because the others need not wait for this answer.
        if let Some(reason) = self.refused().get(sha256) {
            return Err(ReadError::Failed(reason.clone()));
        }
        let question = Question::Count {
            path: path.to_owned(),
            sha256: sha256.to_owned(),
            texts: texts.iter().map(|text| (*text).to_owned()).collect(),
        };
        match self.ask(&question, sha256).map_err(ReadError::Failed)? {
            Reply::Counted(counts) => Ok(counts),
            Reply::Failed(reason) => Err(ReadError::Failed(reason)),
            _ => Err(ReadError::Failed("a count gave no counts".to_owned())),
        }
    }

    fn filter(&self, sha256: &str, output: &str, room: usize) -> Result<Filtered, ReadError> {
        let reply = self.shorten(sha256, output, room);
        match reply.map_err(ReadError::Failed)? {
            Reply::Filtered(filtered) => Ok(filtered),
            Reply::Failed(reason) => Err(ReadError::Failed(reason)),
            _ => Err(ReadError::Failed("a filter gave no output".to_owned())),
        }
    }
}

impl Running {
    fn start(program: &Path) -> Result<Self, Ended> {
        let mut command = Command::new(program);
        command
            .arg(ARGUMENT)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // The process stays as long as the kernel, and would hold a pipe of a command that starts at the same moment.
        only_streams(&mut command);
        let started = command.spawn();
        let mut child = started.map_err(|_| Ended::NotStarted)?;
        let pipes = child.stdin.take().zip(child.stdout.take());
        Ok(Self {
            child,
            pipes: pipes.map(|(input, output)| (input, BufReader::new(output))),
        })
    }

    /// The answer to one line, when it comes in this time. Another thread talks to the process, so that nothing that the
    /// process does or leaves out holds the one who asks. The pipes of a process that did not answer are not used again.
    fn ask(&mut self, line: &str, most: Duration) -> Result<Reply, Ended> {
        let (mut input, mut output) = self.pipes.take().ok_or(Ended::Broken)?;
        let line = line.to_owned();
        let (tell, told) = mpsc::channel();
        let talk = move || {
            let mut answer = Vec::new();
            let asked = input
                .write_all(line.as_bytes())
                .and_then(|()| input.flush())
                .and_then(|()| {
                    Read::take(&mut output, LONGEST_ANSWER).read_until(b'\n', &mut answer)
                });
            // intentionally ignored: when the time is over nobody listens any more, and the pipes close here.
            let _ = tell.send((asked.is_ok(), answer, (input, output)));
        };
        std::thread::Builder::new()
            .spawn(talk)
            .map_err(|_| Ended::NotStarted)?;
        let (asked, answer, pipes) = told.recv_timeout(most).map_err(|_| Ended::Late)?;
        if asked
            && answer.ends_with(b"\n")
            && let Ok(reply) = serde_json::from_slice(&answer)
        {
            self.pipes = Some(pipes);
            return Ok(reply);
        }
        if answer.len() as u64 == LONGEST_ANSWER {
            return Err(Ended::TooLong);
        }
        // Its output has ended or makes no sense, so it is over. Whoever still runs is ended by `drop`.
        Err(match self.child.code_soon() {
            Some(TOO_SLOW) => Ended::TooSlow,
            Some(TOO_LARGE) => Ended::TooLarge,
            _ => Ended::Broken,
        })
    }
}

trait CodeSoon {
    /// The exit code of a process that is about to end.
    fn code_soon(&mut self) -> Option<i32>;
}

impl CodeSoon for Child {
    fn code_soon(&mut self) -> Option<i32> {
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
        // Its number is still its own, because nobody but this handle collects it. The wait has an end: a process that hangs
        // in the system, for example at a disk that is gone, ends only when the system lets it go.
        if self.child.kill().is_ok() {
            self.child.code_soon();
        }
    }
}

/// The side of the process: answers questions until its input ends. The return value is its exit code.
#[must_use]
pub fn serve() -> i32 {
    let here = Here::default();
    let kernel = getppid();
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(question) = line.map_err(drop).and_then(|line| read(&line)) else {
            return 1;
        };
        let reply = within_limits(kernel, &question, || answer(&here, &question));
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
        Question::Filter { output, room } => here
            .filter("", output, *room)
            .map_or_else(failed, Reply::Filtered),
    }
}

/// Does the work while a second thread looks at the time, the memory and the parent, and ends the process at a limit.
fn within_limits<T>(kernel: Pid, question: &Question, work: impl FnOnce() -> T) -> T {
    let (clock, began) = (Instant::now(), used().0);
    let is_over = |time: Duration| match question {
        Question::Search { .. } => time > SEARCH_TIME,
        Question::Count { .. } | Question::Filter { .. } => {
            time > COUNT_TIME || time > KNOWN_TIME && clock.elapsed() > COUNT_CLOCK
        }
    };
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
                if is_over(time.saturating_sub(began)) {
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
