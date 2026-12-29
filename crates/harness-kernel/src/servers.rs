//! Programs that answer questions about the project of a run until nobody asks any more: the code program of the harness, and the
//! language servers of the owner (plan §7.5, H4). Each one runs in the sandbox for one run. It reads what this run may read, changes
//! nothing and reaches nobody, and it ends with its run, when nobody has asked it for a while, or with the kernel.
//!
//! The program of a server of tools that gets a key of the owner is here too (`methods::tool_programs`). It runs outside of the sandbox, after the
//! yes of a person, and it ends in the same way.

use crate::app::App;
use crate::errors::{KernelError, Retry, short};
use harness_ledger::LedgerError;
use harness_trust::sandbox::outside::{Keys, Program};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop, Talk, Warden};
use rand::random;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// Programs of one run, and of all runs together. One that was told to end counts until it has ended.
const MOST_OF_RUN: usize = 6;
const MOST: usize = 24;
/// Between the end of its input and the end of the program.
const GRACE: Duration = Duration::from_secs(5);
/// Whoever waits for a program looks this often whether it was stopped.
const LOOK: Duration = Duration::from_millis(50);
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
    /// The program of the server of tools with this name.
    Tools(String),
}

/// What runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Work {
    InSandbox(Box<SandboxSpec>),
    OfOwner(Program),
}

/// A program to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wish {
    pub run_id: String,
    /// The lease that the run had when somebody asked. The program ends with it.
    pub lease_epoch: i64,
    pub kind: Kind,
    /// The project of the run.
    pub root: PathBuf,
    pub work: Work,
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

    /// Nobody asks it anything more. One that was stopped is told nothing, though it can take a while until it is gone.
    fn is_closed(&self) -> bool {
        self.has_ended() || self.stop.is_set() || locked(&self.life).closed.is_some()
    }

    fn heard(&self) {
        locked(&self.life).last_word = Instant::now();
    }

    /// What it was started for, and with which rights.
    pub const fn wish(&self) -> &Wish {
        &self.wish
    }

    /// Ends the program now.
    pub fn stop(&self) {
        self.close();
        self.stop.now();
    }

    /// Gives bytes to the program, for somebody who does not listen, so the answer has to say when they are lost.
    pub fn tell(&self, bytes: &[u8]) -> Result<(), KernelError> {
        if self.send(bytes)? {
            return Ok(());
        }
        let was_told_to_end = !self.has_ended() && locked(&self.life).closed.is_some();
        Err(if was_told_to_end {
            stopped("the program was told to end and takes nothing more")
        } else {
            self.why_it_ended()
        })
    }

    /// Gives bytes to the program. False when it reads nothing more.
    pub fn send(&self, bytes: &[u8]) -> Result<bool, KernelError> {
        if !self.stop.is_set() && self.talk.send(bytes) {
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

    /// What the program has said, and whether nothing more will come. After a stop nobody waits here for one in the sandbox: until it is sure that
    /// nobody of the program is left it can take 25 seconds on a busy machine, and nothing that it still says counts.
    pub fn receive(&self, most: usize, wait: Duration) -> (Vec<u8>, bool) {
        let begin = Instant::now();
        loop {
            let left = wait.saturating_sub(begin.elapsed());
            let (bytes, has_ended) = self.talk.receive(most, left.min(LOOK));
            if !bytes.is_empty() {
                self.heard();
                return (bytes, has_ended);
            }
            let is_over = has_ended || self.stop.is_set() && !self.is_seen_to_its_end();
            if is_over || left.is_zero() {
                return (bytes, is_over);
            }
        }
    }

    /// Outside of the sandbox a program can change something, so whoever has asked it for that hears of its end only when it is certain. That takes
    /// a few seconds at most.
    const fn is_seen_to_its_end(&self) -> bool {
        matches!(self.wish.kind, Kind::Tools(_))
    }

    /// The input of a program that gets keys is closed first, and whoever closes it again ends the program.
    pub fn close_or_stop(&self) {
        let was_closed = locked(&self.life).closed.is_some();
        if was_closed && self.is_seen_to_its_end() {
            self.stop.now();
        }
        self.close();
    }

    /// Why nothing more comes from it.
    pub fn why_it_ended(&self) -> KernelError {
        let deadline = Instant::now() + GRACE;
        loop {
            if let Some((_, why)) = self.end.get() {
                return why.clone();
            }
            if self.stop.is_set() && !self.is_seen_to_its_end() {
                return stopped("the program was stopped.");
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

/// Somebody has stopped everything of this run. What was asked before that does not begin again.
fn stopped_with_its_run() -> KernelError {
    let text = "the programs of this run were stopped";
    KernelError::new(-32005, "ERR_CODE_STOPPED", text)
}

/// The end of a program in words. What it complained about comes from the program, so stored secrets are taken out.
fn why(app: &App, wish: &Wish, outcome: Result<Outcome, KernelError>) -> KernelError {
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => return error,
    };
    let end = match outcome.end {
        // How it has ended only its keeper knows.
        End::Exited(_) if matches!(wish.work, Work::OfOwner(_)) => "ended".to_owned(),
        End::Exited(code) => format!("ended with code {code}"),
        End::Signal(signal) => format!("was ended by signal {signal}"),
        End::Deadline => "ran for as long as a program may".to_owned(),
        End::OutputLimit => "said more than anybody read".to_owned(),
        End::Stopped => "was stopped".to_owned(),
    };
    let complaint = String::from_utf8_lossy(&outcome.stderr).into_owned();
    let complaint = match app.trust.redactor_of(&wish.root) {
        Ok(redactor) => redactor.text(complaint.trim()),
        Err(_) => "its complaint is not shown: the secrets cannot be read".to_owned(),
    };
    stopped(format!("the program {end}. {complaint}").trim_end())
}

/// The keys of one start, and the folder in which the program begins. A program in the sandbox has none.
type Given = Option<(Keys, PathBuf)>;

fn talk(app: &App, server: &Server, given: Given) -> Result<Outcome, KernelError> {
    let warden = Warden::of_this_program()?;
    match (&server.wish.work, given) {
        (Work::InSandbox(spec), None) => {
            let sandbox = Sandbox::of_this_machine(warden)?.also_closed(app.home.root())?;
            Ok(sandbox.talk(spec, &server.stop, &server.talk)?)
        }
        (Work::OfOwner(program), Some((keys, folder))) => {
            Ok(program.talk(keys, &folder, &warden, &server.stop, &server.talk)?)
        }
        _ => Err(KernelError::internal()),
    }
}

/// The life of one program, on a thread of its own. The first thing that it tells is the server, or why there is none.
fn live(
    app: &App,
    id: &str,
    (wish, stops, given): (Wish, u64, Given),
    tell: &Sender<Result<Arc<Server>, KernelError>>,
) {
    // `trust.kill_sandbox` and the end of the kernel find it in the same list as every command.
    let entry = app
        .guards
        .enter_since(stops, &wish.run_id, wish.lease_epoch, id);
    let entry = match entry.and_then(|entry| entry.ok_or_else(stopped_with_its_run)) {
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
        Kind::Language(_) | Kind::Tools(_) => {
            // It reads the project, and with it the settings of its git.
            let redactor = app.trust.redactor_of(&wish.root);
            redactor.map(|own| Talk::without_secrets(&own))
        }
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
    let why = why(app, &server.wish, talk(app, &server, given));
    // intentionally ignored: nobody else sets the end.
    let _ = server.end.set((Instant::now(), why));
}

type All = BTreeMap<String, Arc<Server>>;

/// The programs of all runs, by their ID.
#[derive(Debug, Default)]
pub struct Servers(Mutex<All>);

impl Servers {
    /// A language server of this run, or the program of a server of tools. Nobody talks with the code program but the kernel.
    pub fn get(&self, run_id: &str, server_id: &str) -> Result<Arc<Server>, KernelError> {
        locked(&self.0)
            .get(server_id)
            .filter(|server| server.wish.run_id == run_id && server.wish.kind != Kind::Code)
            .map(Arc::clone)
            .ok_or_else(|| LedgerError::NotFound("server".into()).into())
    }

    /// Asks the code program of a run. It is started when it does not run, and again when the rules of the run have changed since.
    /// `stops` is the number of `Guards::stops` when somebody asked.
    pub fn ask(
        app: &Arc<App>,
        wish: &Wish,
        stops: u64,
        question: &str,
    ) -> Result<Vec<u8>, KernelError> {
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
                    None => begin(&mut all, app, (wish.clone(), stops, None))?.1,
                }
            };
            if let Some(answer) = server.ask(question)? {
                return Ok(answer);
            }
            if app.guards.stops(&wish.run_id) != stops {
                return Err(stopped_with_its_run());
            }
            if is_last {
                return Err(server.why_it_ended());
            }
        }
        Err(KernelError::internal())
    }

    /// Starts a program and gives its ID. `stops` as for `ask`.
    pub fn start(app: &Arc<App>, wish: Wish, stops: u64) -> Result<String, KernelError> {
        begin(&mut locked(&app.servers.0), app, (wish, stops, None)).map(|(id, _)| id)
    }

    /// The same for a program that gets keys, in this folder.
    pub fn start_with_keys(
        app: &Arc<App>,
        wish: Wish,
        stops: u64,
        given: (Keys, PathBuf),
    ) -> Result<String, KernelError> {
        begin(&mut locked(&app.servers.0), app, (wish, stops, Some(given))).map(|(id, _)| id)
    }

    /// Refuses when one more program of this run could not begin, for whoever has something to lose by asking.
    pub fn has_room(app: &App, run_id: &str) -> Result<(), KernelError> {
        room(&locked(&app.servers.0), run_id)
    }

    /// Called again and again by the loop of the server: ends what nobody asks any more. Whoever ends a run stops its programs there
    /// (`Guards::stop_commands`).
    pub fn look(&self) {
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
            match closed {
                Some(at) if at.elapsed() >= GRACE => server.stop.now(),
                Some(_) => {}
                None if is_idle => server.close(),
                None => {}
            }
        }
    }
}

fn room(all: &All, run_id: &str) -> Result<(), KernelError> {
    let running = || all.values().filter(|server| !server.has_ended());
    let of_run = running().filter(|server| server.wish.run_id == run_id);
    if running().count() >= MOST || of_run.count() >= MOST_OF_RUN {
        return Err(KernelError::paused(
            "as many programs as the kernel allows run now, or are about to end",
        ));
    }
    Ok(())
}

/// Starts a program. Another one of its kind for this run ends, so nobody has to remember an old one.
fn begin(
    all: &mut All,
    app: &Arc<App>,
    (wish, stops, given): (Wish, u64, Given),
) -> Result<(String, Arc<Server>), KernelError> {
    let is_same = |own: &Wish| (&own.run_id, &own.kind) == (&wish.run_id, &wish.kind);
    for server in all.values().filter(|server| is_same(&server.wish)) {
        server.close();
    }
    room(all, &wish.run_id)?;
    let id = format!("srv-{:016x}", random::<u64>());
    let (tell, told) = mpsc::channel();
    let (own_app, own_id) = (Arc::clone(app), id.clone());
    thread::Builder::new()
        .name("code-server".to_owned())
        .spawn(move || live(&own_app, &own_id, (wish, stops, given), &tell))
        .map_err(|_| KernelError::internal())?;
    let server = told.recv().map_err(|_| KernelError::internal())??;
    all.insert(id.clone(), Arc::clone(&server));
    Ok((id, server))
}
