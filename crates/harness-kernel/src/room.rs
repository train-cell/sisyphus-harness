//! How much may work at the same time (plan Appendix J1): the lower one of what the command `bench hardware` measured and what the
//! machine has room for now. A command in the sandbox takes a place here before it begins, and waits a while when none is free.
//!
//! [`at_once`] is the one function that answers "how many". Whoever starts jobs (M1.8, M6.1) asks it, and never the profile: the
//! profile is what another program said.

use crate::app::App;
use crate::errors::KernelError;
use crate::logs;
use harness_guards::at_once::{AtOnce, Machine};
use harness_guards::pressure::Reading;
use harness_ledger::hardware::{self, Newest};
use harness_ledger::runs;
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_trust::sandbox::Stop;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// How long a command waits for a place. A client waits a minute longer than its command may take, so it hears the answer.
pub const WAIT_FOR_PLACE: Duration = Duration::from_secs(30);
/// The room on the machine changes without a sign, so whoever waits looks again this often.
const LOOK_AGAIN: Duration = Duration::from_millis(100);

/// Where the numbers come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    Measured,
    /// Nobody measured this machine with this version of its system.
    Careful,
}

/// How much may work at the same time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Room {
    pub basis: Basis,
    #[serde(flatten)]
    pub numbers: AtOnce,
}

/// This machine and its system, as a profile names them. A member that the system does not give is missing.
fn this_machine(reading: &Reading) -> Vec<(&'static str, Value)> {
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    let release = nix::sys::utsname::uname()
        .ok()
        .and_then(|names| names.release().to_str().map(str::to_owned));
    let machine = Machine::of(reading);
    let mut known = vec![
        ("os", json!(std::env::consts::OS)),
        ("arch", json!(arch)),
        ("cores", json!(machine.cores)),
    ];
    known.extend(release.map(|release| ("os_version", json!(release))));
    known.extend(
        machine
            .memory_bytes
            .map(|bytes| ("memory_bytes", json!(bytes))),
    );
    known
}

/// What a profile says about its machine and this machine does not say about itself. Empty when the profile counts here.
#[must_use]
pub fn differences(profile: &Value, reading: &Reading) -> Vec<&'static str> {
    this_machine(reading)
        .into_iter()
        .filter(|(name, value)| profile["machine"][name] != *value)
        .map(|(name, _)| name)
        .collect()
}

fn measured(newest: &Newest) -> Result<AtOnce, KernelError> {
    let limits = newest.typed()?.limits;
    let number = |limit: i64| u32::try_from(limit).unwrap_or(1);
    Ok(AtOnce {
        runs: number(limits.runs),
        sandboxes: number(limits.sandboxes),
        test_jobs: number(limits.test_jobs),
        cron_jobs: number(limits.cron_jobs),
    })
}

/// What the harness keeps to while this machine has room for all of it: the measured limits, but none higher than the machine can hold. So
/// this is what a person is shown, and not the profile. Without a measurement of this machine the numbers are careful.
pub fn limits(newest: Option<&Newest>, reading: &Reading) -> Result<Room, KernelError> {
    let machine = Machine::of(reading);
    let counts = newest.filter(|newest| differences(&newest.profile, reading).is_empty());
    let (basis, numbers) = match counts {
        Some(newest) => (Basis::Measured, machine.at_most(measured(newest)?)),
        None => (Basis::Careful, machine.careful()),
    };
    Ok(Room { basis, numbers })
}

/// The numbers that count now, for a measurement that was read before.
pub fn with(app: &App, newest: Option<&Newest>) -> Result<Room, KernelError> {
    let reading = app.guards.reading();
    let limits = limits(newest, &reading)?;
    let foreground = crate::guards::Guards::foreground(&app.ledger)?;
    Ok(Room {
        numbers: limits.numbers.now(&reading, foreground),
        ..limits
    })
}

/// The newest measurement for whoever starts work. One that does not read stops no work: the numbers are careful then, and the
/// log says why.
pub fn newest(app: &App) -> Option<Newest> {
    hardware::newest(&app.ledger).unwrap_or_else(|error| {
        let text = format!(
            "the measurement of this machine does not read: {}",
            error.code()
        );
        logs::line(&app.home, &text);
        None
    })
}

/// How much may work at the same time now.
pub fn at_once(app: &App) -> Result<Room, KernelError> {
    with(app, newest(app).as_ref())
}

/// Asked before a run begins that no person asked for: is there room for one more beside those that work? A run of a person,
/// and every run below it, is never refused by a number.
///
/// The first run below `parent` takes over the place of `parent`, which waits for it. Otherwise the two would wait for each
/// other: one for the answer, and one for a place that is free only after the answer.
pub fn allow_run(app: &App, parent: Option<&str>) -> Result<(), KernelError> {
    let working = runs::working(&app.ledger, &app.workers.live(Instant::now()))?;
    if parent.is_some_and(|parent| working.iter().any(|run| run == parent)) {
        return Ok(());
    }
    allow_more(app, working.len(), working.len() + 1)
}

/// The same before a run that stopped gets a new worker, because it works again then. It needs no place of its own above or below a
/// run that lives: the two share one.
pub fn allow_again(app: &App, run_id: &str) -> Result<(), KernelError> {
    let origins = runs::origins(&app.ledger, run_id)?;
    if origins.iter().all(|origin| *origin == OriginId::User) {
        return Ok(());
    }
    let mut live = app.workers.live(Instant::now());
    // A connection of its lost worker may still be open. That one can do nothing any more.
    live.retain(|run| run != run_id);
    let before = runs::working(&app.ledger, &live)?.len();
    live.push(run_id.to_owned());
    let after = runs::working(&app.ledger, &live)?.len();
    allow_more(app, before, after)
}

/// Whether so many runs may work `after` a change. One that makes them no more is always allowed.
fn allow_more(app: &App, before: usize, after: usize) -> Result<(), KernelError> {
    if after <= before {
        return Ok(());
    }
    let most = at_once(app)?.numbers.runs;
    if after <= usize::try_from(most).unwrap_or(usize::MAX) {
        return Ok(());
    }
    Err(KernelError::paused(&format!(
        "{before} runs work now, and this computer has room for {most}"
    )))
}

/// Who waits. A person goes first, and after that whoever came first.
type Turn = (bool, u64);

#[derive(Debug, Default)]
struct Line {
    taken: u32,
    next: u64,
    waiting: BTreeSet<Turn>,
}

/// The places for commands in the sandbox, of all runs together.
#[derive(Debug, Default)]
pub struct Places {
    line: Mutex<Line>,
    changed: Condvar,
}

/// One place. It is free again when this value ends.
#[derive(Debug)]
pub struct Place<'a> {
    places: &'a Places,
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        let mut line = self.places.lock();
        line.taken = line.taken.saturating_sub(1);
        drop(line);
        self.places.changed.notify_all();
    }
}

/// A place in the line. Whoever leaves it, for whatever reason, lets the next one look.
struct Waiting<'a> {
    places: &'a Places,
    turn: Turn,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.places.lock().waiting.remove(&self.turn);
        self.places.changed.notify_all();
    }
}

impl Places {
    /// No code can panic while it holds the lock, so a poisoned lock holds a whole line.
    fn lock(&self) -> MutexGuard<'_, Line> {
        self.line.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes a place, or waits for one until `stop` is set or `wait` is over. `most` is asked again and again: the number falls and
    /// rises with the room on the machine. Whoever has a place keeps it when the number falls. Something else may have changed while it
    /// waited, so the caller asks again whether it may begin.
    pub fn take(
        &self,
        most: &dyn Fn() -> Result<u32, KernelError>,
        is_background: bool,
        stop: &Stop,
        wait: Duration,
    ) -> Result<Place<'_>, KernelError> {
        let until = Instant::now() + wait;
        let mut line = self.lock();
        let turn = (is_background, line.next);
        line.next += 1;
        line.waiting.insert(turn);
        drop(line);
        let _waiting = Waiting { places: self, turn };
        loop {
            // Not under the lock: it reads the machine.
            let most = most()?;
            // The last place is kept for a person, who would wait for a long command of the background otherwise.
            let most = if is_background {
                most.min(most.saturating_sub(1).max(1))
            } else {
                most
            };
            if stop.is_set() {
                return Err(KernelError::paused(
                    "it was stopped before the command began",
                ));
            }
            let mut line = self.lock();
            if line.waiting.first() == Some(&turn) && line.taken < most {
                line.taken += 1;
                return Ok(Place { places: self });
            }
            let now = Instant::now();
            if now >= until {
                return Err(KernelError::paused(&format!(
                    "{} commands run now, and this computer has room for {most}",
                    line.taken
                )));
            }
            let pause = LOOK_AGAIN.min(until - now);
            // ignored: whether it was called or the time was over, it looks again
            drop(self.changed.wait_timeout(line, pause));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;

    const LONG: Duration = Duration::from_secs(60);

    fn waiting(places: &Places, number: usize) {
        while places.lock().waiting.len() != number {
            std::thread::yield_now();
        }
    }

    #[test]
    fn a_full_line_waits_and_a_place_that_ends_calls_the_next() {
        let places = Places::default();
        let one: &(dyn Fn() -> _ + Sync) = &|| Ok(1);
        let stop = Stop::default();
        let first = places.take(one, false, &stop, LONG).unwrap();
        std::thread::scope(|scope| {
            let second = scope.spawn(|| drop(places.take(one, false, &stop, LONG).unwrap()));
            waiting(&places, 1);
            assert!(!second.is_finished());
            drop(first);
            second.join().unwrap();
        });
        let line = places.lock();
        assert_eq!((line.taken, line.waiting.len()), (0, 0));
    }

    #[test]
    fn a_person_goes_before_the_background_that_came_first() {
        let places = Places::default();
        let one: &(dyn Fn() -> _ + Sync) = &|| Ok(1);
        let stop = Stop::default();
        let first = places.take(one, false, &stop, LONG).unwrap();
        let (said, order) = mpsc::channel();
        std::thread::scope(|scope| {
            for (number, (name, is_background)) in
                [("trial", true), ("person", false), ("late", false)]
                    .into_iter()
                    .enumerate()
            {
                let (said, places, stop) = (said.clone(), &places, &stop);
                scope.spawn(move || {
                    let place = places.take(one, is_background, stop, LONG).unwrap();
                    said.send(name).unwrap();
                    drop(place);
                });
                waiting(places, number + 1);
            }
            drop(first);
        });
        drop(said);
        assert_eq!(
            order.iter().collect::<Vec<_>>(),
            ["person", "late", "trial"]
        );
    }

    #[test]
    fn the_background_leaves_the_last_place_to_a_person_unless_there_is_only_one() {
        let places = Places::default();
        let stop = Stop::default();
        let short = Duration::from_millis(1);
        let take =
            |most: u32, is_background| places.take(&move || Ok(most), is_background, &stop, short);
        let one = take(3, true).unwrap();
        let two = take(3, true).unwrap();
        assert!(take(3, true).is_err());
        let person = take(3, false).unwrap();
        assert!(take(3, false).is_err());
        drop((person, one, two));
        let _only = take(1, true).unwrap();
        assert!(take(1, false).is_err());
    }

    #[test]
    fn a_stop_and_the_end_of_the_time_leave_the_line() {
        let places = Places::default();
        let one: &(dyn Fn() -> _ + Sync) = &|| Ok(1);
        let (free, stopped) = (Stop::default(), Stop::default());
        let first = places.take(one, false, &free, LONG).unwrap();
        std::thread::scope(|scope| {
            let second = scope.spawn(|| places.take(one, false, &stopped, LONG).map(drop));
            waiting(&places, 1);
            stopped.now();
            assert_eq!(second.join().unwrap().unwrap_err().code, "ERR_PAUSED");
        });
        let short = Duration::from_millis(1);
        let error = places.take(one, false, &free, short).unwrap_err();
        assert_eq!(
            (error.code, error.retry.as_str()),
            ("ERR_PAUSED", "safe"),
            "{error}"
        );
        assert!(error.message.contains("1 commands run now"), "{error}");
        drop(first);
        places.take(one, false, &free, short).unwrap();
    }

    /// Many come for the last place at the same moment, again and again.
    #[test]
    fn never_more_have_a_place_than_there_are() {
        let places = Places::default();
        let (now, highest) = (AtomicU32::new(0), AtomicU32::new(0));
        let three: &(dyn Fn() -> _ + Sync) = &|| Ok(3);
        let stop = Stop::default();
        std::thread::scope(|scope| {
            for number in 0..12_u32 {
                let (places, now, highest, stop) = (&places, &now, &highest, &stop);
                scope.spawn(move || {
                    for _ in 0..20 {
                        let place = places.take(three, number % 2 == 0, stop, LONG).unwrap();
                        let taken = now.fetch_add(1, Ordering::SeqCst) + 1;
                        highest.fetch_max(taken, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_micros(200));
                        now.fetch_sub(1, Ordering::SeqCst);
                        drop(place);
                    }
                });
            }
        });
        assert_eq!(highest.load(Ordering::SeqCst), 3);
        let line = places.lock();
        assert_eq!((line.taken, line.waiting.len()), (0, 0));
    }

    /// The machine gets room again while a command waits, and nobody calls.
    #[test]
    fn a_number_that_rises_is_seen_without_a_call() {
        let places = Places::default();
        let most = AtomicU32::new(1);
        let now: &(dyn Fn() -> _ + Sync) = &|| Ok(most.load(Ordering::SeqCst));
        let stop = Stop::default();
        let _first = places.take(now, false, &stop, LONG).unwrap();
        std::thread::scope(|scope| {
            let second = scope.spawn(|| places.take(now, false, &stop, LONG).map(drop));
            waiting(&places, 1);
            most.store(2, Ordering::SeqCst);
            second.join().unwrap().unwrap();
        });
        // It has fallen below what runs already: nobody loses a place, and nobody gets one.
        most.store(0, Ordering::SeqCst);
        assert!(
            places
                .take(now, false, &stop, Duration::from_millis(1))
                .is_err()
        );
    }
}
