//! The jobs that run now (plan §7.6 "Background jobs"): commands that go on when the turn that began them is over. Each one has a thread
//! of the kernel that follows it to its end, so a client may come and go. The ledger has every job (`harness_ledger::jobs`), and this
//! list has what only a running one has: its output of this moment, and the way to stop it.
//!
//! No signal is sent from here. A job is a command of the sandbox like every other one, and only the sandbox ends it (`Stop`).

use crate::app::App;
use crate::errors::KernelError;
use crate::guards::Entry;
use crate::logs;
use harness_ledger::jobs::{self, JobEnd, LogPiece, NewJob};
use harness_store::{PutOptions, RetentionClass};
use harness_trust::redact::{Redactor, Stream};
use harness_trust::sandbox::{End, Live, Outcome, Prepared, Stop};
use std::collections::BTreeMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Jobs that run at the same time, of all sessions together. A ninth one is refused at once.
pub const MOST: usize = 8;
/// The output goes to the store in parts of this size.
const PIECE: usize = 64 * 1024;
/// So much of the end of the output comes with the report.
const TAIL: usize = 2_000;
/// The answers of `Guards::allow_command` that end a job. A ledger that is busy for a moment ends none.
const REFUSALS: [&str; 4] = [
    "ERR_EVOLUTION_OFF",
    "ERR_GROWTH_OFF",
    "ERR_PAUSED",
    "ERR_AWAY_REFUSED",
];

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The output of a job without stored secrets.
#[derive(Debug)]
struct Log {
    /// How much of what the command wrote is in `clean` already, or held back in `stream`.
    seen: usize,
    /// Nothing after the end.
    stream: Option<Stream>,
    clean: Vec<u8>,
    /// The parts in the store, in order, as the ledger has them.
    kept: Vec<LogPiece>,
}

/// A job that runs now.
#[derive(Debug)]
pub struct Job {
    id: String,
    run_id: String,
    project: String,
    live: Live,
    stop: Stop,
    log: Mutex<Log>,
}

impl Job {
    pub fn has_started(&self) -> bool {
        self.live.has_started()
    }

    /// Ends the command of the job, through its sandbox.
    pub fn stop(&self) {
        self.stop.now();
    }

    /// Shows the whole output so far, without stored secrets. Letters that could become one come with the next ones.
    pub fn show<T>(&self, show: impl FnOnce(&[u8]) -> T) -> T {
        show(&self.read(false).clean)
    }

    /// Takes what the command wrote since the last look into the clean output.
    fn read(&self, is_over: bool) -> MutexGuard<'_, Log> {
        let mut log = locked(&self.log);
        let fresh = self.live.output(log.seen);
        log.seen += fresh.len();
        if let Some(mut stream) = log.stream.take() {
            let clean = stream.push(&fresh);
            log.clean.extend(clean);
            if is_over {
                let rest = stream.finish();
                log.clean.extend(rest);
            } else {
                log.stream = Some(stream);
            }
        }
        log
    }

    /// Puts what is new into the store. The last part grows until it is full, so it is stored again with what came to it, and the
    /// part that it replaces goes with the next cleanup. Nothing when there is nothing new.
    fn keep(&self, app: &App, is_over: bool) -> Result<Option<Vec<LogPiece>>, KernelError> {
        let mut log = self.read(is_over);
        let is_full = |piece: &LogPiece| piece.bytes == PIECE as u64;
        let mut pieces: Vec<LogPiece> = log
            .kept
            .iter()
            .take_while(|one| is_full(one))
            .cloned()
            .collect();
        let stored: u64 = log.kept.iter().map(|piece| piece.bytes).sum();
        if stored == log.clean.len() as u64 {
            return Ok(None);
        }
        for part in log.clean[pieces.len() * PIECE..].chunks(PIECE) {
            let options = PutOptions {
                project: &self.project,
                retention: RetentionClass::Evidence,
                limit: PIECE as u64,
            };
            pieces.push(LogPiece {
                sha256: app.store.blobs.put(Cursor::new(part), &options)?,
                bytes: part.len() as u64,
            });
        }
        log.kept.clone_from(&pieces);
        Ok(Some(pieces))
    }

    /// The last lines, for the report.
    fn tail(&self) -> String {
        self.show(|clean| {
            let from = clean.len().saturating_sub(TAIL);
            let text = String::from_utf8_lossy(&clean[from..]);
            // The first line is cut somewhere, and so may be a letter in it.
            let whole = text.split_once('\n').map(|(_, rest)| rest);
            whole
                .filter(|rest| from > 0 && !rest.is_empty())
                .unwrap_or(&text)
                .to_owned()
        })
    }
}

/// The place of a job in the list. It is free again when this value ends, which is after the end of the job is written.
pub struct Place {
    app: Arc<App>,
    pub job: Arc<Job>,
}

impl Drop for Place {
    fn drop(&mut self) {
        locked(&self.app.jobs.0).remove(&self.job.id);
    }
}

/// The jobs of all sessions that run now, by their ID.
#[derive(Debug, Default)]
pub struct Jobs(Mutex<BTreeMap<String, Arc<Job>>>);

impl Jobs {
    pub fn get(&self, job_id: &str) -> Option<Arc<Job>> {
        locked(&self.0).get(job_id).cloned()
    }

    pub fn is_empty(&self) -> bool {
        locked(&self.0).is_empty()
    }

    /// Takes a place before anything is written down or used up, so a full list costs nobody an approval.
    pub fn place(
        app: &Arc<App>,
        (id, run_id, project): (&str, &str, &str),
        stop: &Stop,
        redactor: &Redactor,
    ) -> Result<Place, KernelError> {
        let mut all = locked(&app.jobs.0);
        if all.len() >= MOST {
            return Err(KernelError::paused(&format!(
                "{MOST} background jobs run already; wait for one or stop one"
            )));
        }
        let job = Arc::new(Job {
            id: id.to_owned(),
            run_id: run_id.to_owned(),
            project: project.to_owned(),
            live: Live::default(),
            stop: stop.clone(),
            log: Mutex::new(Log {
                seen: 0,
                stream: Some(redactor.stream()),
                clean: Vec::new(),
                kept: Vec::new(),
            }),
        });
        all.insert(id.to_owned(), Arc::clone(&job));
        Ok(Place {
            app: Arc::clone(app),
            job,
        })
    }

    /// Called again and again by the loop of the server: what the jobs have written so far goes to the store, so a killed kernel
    /// leaves it behind. A job whose run may not go on any more is stopped here, as its next command would be refused.
    pub fn look(app: &App) {
        let all: Vec<Arc<Job>> = locked(&app.jobs.0).values().cloned().collect();
        for job in all.iter().filter(|job| job.has_started()) {
            let kept = job.keep(app, false).and_then(|log| {
                log.map_or(Ok(()), |log| {
                    jobs::keep_log(&app.ledger, &job.id, &log).map_err(KernelError::from)
                })
            });
            if let Err(error) = kept {
                note(app, job, "the output is not kept yet", &error);
            }
            if let Err(error) = app.guards.allow_command(&app.ledger, &job.run_id)
                && REFUSALS.contains(&error.code)
            {
                note(app, job, "it may not go on", &error);
                job.stop();
            }
        }
    }
}

fn note(app: &App, job: &Job, what: &str, error: &KernelError) {
    let text = format!("job {}: {what}: {}", job.id, error.code);
    logs::line(&app.home, &text);
}

/// Follows a job from its start to its end, on a thread of its own. The entry of its command leaves the list last, and so does the
/// place, so a stop of the kernel waits for the end of the job to be written.
pub fn follow(place: Place, entry: Entry, prepared: Prepared) -> Result<(), KernelError> {
    let (app, job) = (Arc::clone(&place.app), Arc::clone(&place.job));
    let outcome = prepared.run_live(&job.stop, &job.live);
    if !job.has_started() {
        // It was refused, or stopped before its first moment. Whoever asked for it still waits and is told.
        return match outcome {
            Ok(_) => Err(KernelError::paused("the job was stopped before it began")),
            Err(error) => Err(error.into()),
        };
    }
    let log = match job.keep(&app, true) {
        Ok(log) => log,
        Err(error) => {
            note(&app, &job, "the end of the output is lost", &error);
            None
        }
    };
    let log = log.unwrap_or_else(|| locked(&job.log).kept.clone());
    let written = match outcome {
        Ok(outcome) => jobs::end(&app.ledger, &job.id, &end_of(&outcome), &log, &job.tail()),
        Err(error) => {
            note(&app, &job, "nobody saw its end", &error.into());
            jobs::lose(&app.ledger, &job.id, &job.tail())
        }
    };
    if let Err(error) = written {
        // The next start finds it open, and says that it was lost.
        note(&app, &job, "its end is not written down", &error.into());
    }
    drop(entry);
    drop(place);
    Ok(())
}

fn end_of(outcome: &Outcome) -> JobEnd {
    let (end, code) = match outcome.end {
        End::Exited(code) => ("exited", Some(code)),
        End::Signal(signal) => ("signal", Some(signal)),
        End::Deadline => ("deadline", None),
        End::OutputLimit => ("output_limit", None),
        End::Stopped => ("stopped", None),
    };
    JobEnd {
        end: end.to_owned(),
        code: code.map(i64::from),
        duration_ms: i64::try_from(outcome.duration.as_millis()).unwrap_or(i64::MAX),
    }
}

/// The record of a job that is about to start, for `jobs::start`.
pub fn new_job(
    job_id: &str,
    run_id: &str,
    project_id: &str,
    title: &str,
    effect_id: &str,
) -> NewJob {
    NewJob {
        job_id: job_id.to_owned(),
        run_id: run_id.to_owned(),
        project_id: project_id.to_owned(),
        title: title.to_owned(),
        effect_id: effect_id.to_owned(),
    }
}
