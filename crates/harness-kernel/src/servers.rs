//! Programs that answer questions about the project of a run until nobody asks any more: the code program of the harness, and the
//! language servers of the owner (plan §7.5, H4). Each one runs in the sandbox for one run. It reads what this run may read, changes
//! nothing and reaches nobody, and it ends with its run, when nobody has asked it for a while, or with the kernel.

use crate::app::App;
use crate::errors::{KernelError, Retry, short};
use harness_ledger::{Ledger, LedgerError, runs};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop, Talk, Warden};
use rand::random;
use std::collections::BTreeMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// Programs of one run, and of all runs together.
const MOST_OF_RUN: usize = 6;
const MOST: usize = 24;
/// One that is asked to end takes its time, and so long it still counts. So there can be so many times more of them than open ones.
const ENDING: usize = 2;
/// Between the end of its input and the end of the program.
const GRACE: Duration = Duration::from_secs(5);
/// How long the end of a program can still be asked about.
const REMEMBERED: Duration = Duration::from_secs(120);
/// An answer comes in this time and is no longer than this. Reading a large project for the first time takes the longest.
const ANSWER: Duration = Duration::from_secs(120);
const MOST_ANSWER: usize = 12 << 20;

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a program is for its run. A run has one of each kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// The code program of the harness.
    Code,
    /// The language server for this language.
    Language(String),
}

/// A program to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wish {
    pub run_id: String,
    pub kind: Kind,
    pub spec: SandboxSpec,
    /// It ends when nobody has asked for so long.
    pub idle: Duration,
}

#[derive(Debug)]
struct Life {
    /// The last word in one of the two directions.
    last_word: Instant,
    /// Since when its input is closed.
    closed: Option<Instant>,
}

/// A program that runs, or has ended a moment ago.
#[derive(Debug)]
pub struct Server {
    wish: Wish,
    talk: Talk,
    stop: Stop,
    life: Mutex<Life>,
    /// When it ended, and why.
    end: OnceLock<(Instant, KernelError)>,
    /// Whoever asks the code program holds this until the answer is there.
    turn: Mutex<()>,
}

impl Server {
    fn has_ended(&self) -> bool {
        self.end.get().is_some()
    }

    /// Closes the input. Most programs end by themselves then, and the others a moment later (`Servers::look`).
    pub fn close(&self) {
        locked(&self.life).closed.get_or_insert_with(Instant::now);
        self.talk.close();
    }

    fn is_closed(&self) -> bool {
        self.has_ended() || locked(&self.life).closed.is_some()
    }

    fn heard(&self) {
        locked(&self.life).last_word = Instant::now();
    }

    /// Whether it was started with the same rights to read. `reader` has those of now.
    pub fn reads_like(&self, reader: &SandboxSpec) -> bool {
        let own = &self.wish.spec;
        (&own.project, &own.hidden, &own.unreadable)
            == (&reader.project, &reader.hidden, &reader.unreadable)
    }

    /// Ends the program now.
    pub fn stop(&self) {
        self.close();
        self.stop.now();
    }

    /// Gives bytes to the program. False when it reads nothing more.
    pub fn send(&self, bytes: &[u8]) -> Result<bool, KernelError> {
        if self.talk.send(bytes) {
            self.heard();
            return Ok(true);
        }
        // The end of the conversation is known a moment before the end of the program.
        if self.is_closed() || self.talk.receive(0, Duration::ZERO).1 {
            return Ok(false);
        }
        Err(KernelError::paused(
            "the program does not read what waits for it",
        ))
    }

    /// What the program has said, and whether nothing more will come.
    pub fn receive(&self, most: usize, wait: Duration) -> (Vec<u8>, bool) {
        let (bytes, has_ended) = self.talk.receive(most, wait);
        if !bytes.is_empty() {
            self.heard();
        }
        (bytes, has_ended)
    }

    /// Why nothing more comes from it.
    pub fn why_it_ended(&self) -> KernelError {
        let deadline = Instant::now() + GRACE;
        loop {
            if let Some((_, why)) = self.end.get() {
                return why.clone();
            }
            if Instant::now() >= deadline {
                return stopped("the program ends");
            }
            thread::sleep(Duration::from_millis(5));
        }
    }

    /// Asks one question on a line. Nothing when the program ended before its answer.
    fn ask(&self, question: &str) -> Result<Option<Vec<u8>>, KernelError> {
        let _turn = locked(&self.turn);
        if !self.send(format!("{question}\n").as_bytes())? {
            return Ok(None);
        }
        let deadline = Instant::now() + ANSWER;
        let mut line = Vec::new();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let (bytes, has_ended) = self.receive(1 << 20, left);
            let end = bytes.iter().position(|byte| *byte == b'\n');
            line.extend_from_slice(&bytes[..end.unwrap_or(bytes.len())]);
            if end.is_some() {
                return Ok(Some(line));
            }
            if has_ended {
                return Ok(None);
            }
            if left.is_zero() || line.len() > MOST_ANSWER {
                // What it says next would be taken for the answer to the next question.
                self.stop();
                return Err(stopped("the code program gave no answer and was stopped"));
            }
        }
    }
}

/// The program is gone. Whoever asks again gets a new one.
pub fn stopped(why: &str) -> KernelError {
    KernelError {
        retry: Retry::Safe,
        ..KernelError::new(-32005, "ERR_CODE_STOPPED", short(why))
    }
}

/// The end of a program in words. What it complained about comes from the program, so stored secrets are taken out.
fn why(app: &App, outcome: Result<Outcome, KernelError>) -> KernelError {
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => return error,
    };
    let end = match outcome.end {
        End::Exited(code) => format!("ended with code {code}"),
        End::Signal(signal) => format!("was ended by signal {signal}"),
        End::Deadline => "ran for as long as a program may".to_owned(),
        End::OutputLimit => "said more than anybody read".to_owned(),
        End::Stopped => "was stopped".to_owned(),
    };
    let complaint = String::from_utf8_lossy(&outcome.stderr).into_owned();
    let complaint = match app.trust.redactor() {
        Ok(redactor) => redactor.text(complaint.trim()),
        Err(_) => "its complaint is not shown: the secrets cannot be read".to_owned(),
    };
    stopped(format!("the program {end}. {complaint}").trim_end())
}

fn talk(app: &App, server: &Server) -> Result<Outcome, KernelError> {
    let sandbox =
        Sandbox::of_this_machine(Warden::of_this_program()?)?.also_closed(app.home.root())?;
    Ok(sandbox.talk(&server.wish.spec, &server.stop, &server.talk)?)
}

/// The life of one program, on a thread of its own. The first thing that it tells is the server, or why there is none.
fn live(app: &App, id: &str, wish: Wish, tell: &Sender<Result<Arc<Server>, KernelError>>) {
    // `trust.kill_sandbox` and the end of the kernel find it in the same list as every command.
    let entry = match app.guards.enter(&wish.run_id, id) {
        Ok(entry) => entry,
        Err(error) => {
            // intentionally ignored: whoever asked waits for this, or has ended.
            let _ = tell.send(Err(error));
            return;
        }
    };
    // What the code program says becomes JSON first, and one of its answers has bytes for a file (`methods::code`).
    let talk_of_kind = match wish.kind {
        Kind::Code => Ok(Talk::default()),
        Kind::Language(_) => app.trust.redactor().map(|own| Talk::without_secrets(&own)),
    };
    let own_talk = match talk_of_kind {
        Ok(talk) => talk,
        Err(error) => {
            // intentionally ignored: whoever asked waits for this, or has ended.
            let _ = tell.send(Err(error.into()));
            return;
        }
    };
    let server = Arc::new(Server {
        wish,
        talk: own_talk,
        stop: entry.stop.clone(),
        life: Mutex::new(Life {
            last_word: Instant::now(),
            closed: None,
        }),
        end: OnceLock::new(),
        turn: Mutex::default(),
    });
    // intentionally ignored: whoever asked waits for this, or has ended.
    let _ = tell.send(Ok(Arc::clone(&server)));
    let why = why(app, talk(app, &server));
    // intentionally ignored: nobody else sets the end.
    let _ = server.end.set((Instant::now(), why));
}

type All = BTreeMap<String, Arc<Server>>;

/// The programs of all runs, by their ID.
#[derive(Debug, Default)]
pub struct Servers(Mutex<All>);

impl Servers {
    /// A program of this run.
    pub fn get(&self, run_id: &str, server_id: &str) -> Result<Arc<Server>, KernelError> {
        locked(&self.0)
            .get(server_id)
            .filter(|server| server.wish.run_id == run_id)
            .map(Arc::clone)
            .ok_or_else(|| LedgerError::NotFound("server".into()).into())
    }

    /// Asks the code program of a run. It is started when it does not run, and again when the rules of the run have changed since.
    pub fn ask(app: &Arc<App>, wish: &Wish, question: &str) -> Result<Vec<u8>, KernelError> {
        // The one that runs may end in this moment, because nobody had asked it for a while.
        for is_last in [false, true] {
            let server = {
                let mut all = locked(&app.servers.0);
                let running = all
                    .values()
                    .find(|server| server.wish == *wish && !server.is_closed())
                    .map(Arc::clone);
                match running {
                    Some(server) => server,
                    None => begin(&mut all, app, wish.clone())?.1,
                }
            };
            if let Some(answer) = server.ask(question)? {
                return Ok(answer);
            }
            if is_last {
                return Err(server.why_it_ended());
            }
        }
        Err(KernelError::internal())
    }

    /// Starts a program and gives its ID.
    pub fn start(app: &Arc<App>, wish: Wish) -> Result<String, KernelError> {
        begin(&mut locked(&app.servers.0), app, wish).map(|(id, _)| id)
    }

    /// Called again and again by the loop of the server: ends what nobody asks any more and what outlived its run.
    pub fn look(&self, ledger: &Ledger) {
        let mut all = locked(&self.0);
        all.retain(|_, server| {
            let end = server.end.get();
            end.is_none_or(|(at, _)| at.elapsed() < REMEMBERED)
        });
        for server in all.values().filter(|server| !server.has_ended()) {
            let (is_idle, closed) = {
                let life = locked(&server.life);
                (life.last_word.elapsed() >= server.wish.idle, life.closed)
            };
            let is_over = || {
                runs::get(ledger, &server.wish.run_id).is_ok_and(|run| runs::is_terminal(run.state))
            };
            match closed {
                Some(at) if at.elapsed() >= GRACE => server.stop.now(),
                Some(_) => {}
                None if is_idle || is_over() => server.close(),
                None => {}
            }
        }
    }
}

/// Starts a program. Another one of its kind for this run ends, so nobody has to remember an old one.
fn begin(all: &mut All, app: &Arc<App>, wish: Wish) -> Result<(String, Arc<Server>), KernelError> {
    let is_same = |own: &Wish| (&own.run_id, &own.kind) == (&wish.run_id, &wish.kind);
    for server in all.values().filter(|server| is_same(&server.wish)) {
        server.close();
    }
    let running = || all.values().filter(|server| !server.has_ended());
    let open = || running().filter(|server| !server.is_closed());
    let is_of_run = |server: &&Arc<Server>| server.wish.run_id == wish.run_id;
    if open().count() >= MOST
        || open().filter(is_of_run).count() >= MOST_OF_RUN
        || running().count() >= ENDING * MOST
        || running().filter(is_of_run).count() >= ENDING * MOST_OF_RUN
    {
        return Err(KernelError::paused(
            "as many programs as the kernel allows answer questions now",
        ));
    }
    let id = format!("srv-{:016x}", random::<u64>());
    let (tell, told) = mpsc::channel();
    let (own_app, own_id) = (Arc::clone(app), id.clone());
    thread::Builder::new()
        .name("code-server".to_owned())
        .spawn(move || live(&own_app, &own_id, wish, &tell))
        .map_err(|_| KernelError::internal())?;
    let server = told.recv().map_err(|_| KernelError::internal())??;
    all.insert(id.clone(), Arc::clone(&server));
    Ok((id, server))
}
