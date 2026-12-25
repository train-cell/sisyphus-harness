//! Maintenance of the store: the cleanup of content that nothing refers to any more, and of the command log past its
//! retention. It runs at each start, and once a day in a moment when it is in nobody's way (decision 0002). A failed cleanup
//! is logged, and the kernel goes on.
//!
//! A gateway and the calendar stay connected for weeks, so a connected client does not hold it up. It takes nothing from anybody either: the
//! store and the ledger do each step of it under their own lock, and content that was stored a moment ago has its grace. It only makes others
//! wait, so it leaves a run alone and looks for a quiet moment.
//!
//! The daily rule takes the time as a parameter (`Schedule::due`, `Schedule::ran`), so a test drives the clock
//! instead of waiting a day.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::app::App;
use crate::logs;
use harness_ledger::blobs::GRACE_SECONDS;

/// How often the cleanup runs, and how long nobody has asked anything before it does.
#[derive(Debug, Clone, Copy)]
pub struct Rhythm {
    pub every: Duration,
    pub quiet: Duration,
}

impl Rhythm {
    pub const DAILY: Self = Self {
        every: Duration::from_secs(24 * 60 * 60),
        quiet: Duration::from_secs(10),
    };
}

/// When the cleanup last ran, and whether it is due.
#[derive(Debug, Clone, Copy)]
pub struct Schedule {
    rhythm: Rhythm,
    last: Instant,
}

impl Schedule {
    /// A schedule whose last cleanup was at `now`: the next one is a day later.
    pub fn new(rhythm: Rhythm, now: Instant) -> Self {
        Self { rhythm, last: now }
    }

    /// True when a day has passed since the last cleanup, no run is at work and nobody has asked anything for a while. A gateway asks every
    /// second whether something waits, so after a second day it is enough that no run is at work.
    pub fn due(&self, calls: &Calls, has_run: impl FnOnce() -> bool, now: Instant) -> bool {
        let waited = now.saturating_duration_since(self.last);
        let Rhythm { every, quiet } = self.rhythm;
        waited >= every && (waited >= every * 2 || calls.quiet_for(now) >= quiet) && !has_run()
    }

    /// Records that a cleanup ran at `now`.
    pub fn ran(&mut self, now: Instant) {
        self.last = now;
    }
}

/// The calls of all clients: how many are at work now, and when the last one began or ended.
#[derive(Debug)]
pub struct Calls(Mutex<(usize, Instant)>);

impl Calls {
    pub fn new(now: Instant) -> Self {
        Self(Mutex::new((0, now)))
    }

    /// A call begins. It ends when the answer is dropped, however that happens.
    pub fn begin(&self) -> Call<'_> {
        self.change(|at_work| at_work + 1);
        Call(self)
    }

    fn quiet_for(&self, now: Instant) -> Duration {
        let (at_work, last) = *self.lock();
        if at_work > 0 {
            return Duration::ZERO;
        }
        now.saturating_duration_since(last)
    }

    fn change(&self, count: impl FnOnce(usize) -> usize) {
        let mut calls = self.lock();
        *calls = (count(calls.0), Instant::now());
    }

    /// No code can panic while it holds the lock, so a poisoned lock holds a whole value.
    fn lock(&self) -> MutexGuard<'_, (usize, Instant)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One call that is at work.
pub struct Call<'a>(&'a Calls);

impl Drop for Call<'_> {
    fn drop(&mut self) {
        self.0.change(|at_work| at_work.saturating_sub(1));
    }
}

/// Removes the content of the store that no reference holds, past the grace, and the command log, the messages of the outbox and the uses of
/// flags past their retention. The rows go first, then their files, then any file with no row. A kill in between loses no
/// referenced content, and the next cleanup finishes.
pub fn reclaim(app: &App) {
    match app.store.blobs.reclaim(GRACE_SECONDS) {
        Ok(removed) => logs::line(
            &app.home,
            &format!("cleanup removed {} unreferenced blob(s)", removed.len()),
        ),
        Err(error) => logs::line(&app.home, &format!("cleanup failed: {}", error.message())),
    }
    match harness_ledger::retention::prune_commands(app.ledger.as_ref()) {
        Ok(pruned) => logs::line(
            &app.home,
            &format!("cleanup pruned {pruned} old command(s)"),
        ),
        Err(error) => logs::line(
            &app.home,
            &format!("command cleanup failed: {}", error.code()),
        ),
    }
    match harness_ledger::retention::prune_outbox(app.ledger.as_ref()) {
        Ok(pruned) => logs::line(
            &app.home,
            &format!("cleanup pruned {pruned} old message(s)"),
        ),
        Err(error) => logs::line(
            &app.home,
            &format!("message cleanup failed: {}", error.code()),
        ),
    }
    match harness_ledger::retention::prune_uses(app.ledger.as_ref()) {
        Ok(pruned) => logs::line(
            &app.home,
            &format!("cleanup pruned {pruned} old day(s) of flag uses"),
        ),
        Err(error) => logs::line(
            &app.home,
            &format!("cleanup of flag uses failed: {}", error.code()),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: Duration = Rhythm::DAILY.every;
    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn a_daily_cleanup_is_due_when_a_day_has_passed_and_nobody_has_asked_anything_for_a_while() {
        let calls = Calls::new(Instant::now());
        let start = Instant::now();
        let schedule = Schedule::new(Rhythm::DAILY, start);
        let due = |now| schedule.due(&calls, || false, now);
        assert!(!due(start + DAY - SECOND), "not a day yet");
        assert!(due(start + DAY), "a day, and nobody asks");
        let call = calls.begin();
        assert!(!due(start + DAY), "somebody is being answered");
        drop(call);
        assert!(due(start + DAY), "and has their answer for long");
    }

    #[test]
    fn a_client_that_asks_every_second_puts_the_cleanup_off_for_one_more_day_and_a_run_puts_it_off_until_its_end()
     {
        let start = Instant::now();
        let schedule = Schedule::new(Rhythm::DAILY, start);
        let asked_at = |now: Instant| Calls::new(now - SECOND);
        for (now, has_run, is_due) in [
            (start + DAY, false, false),
            (start + DAY * 2 - SECOND, false, false),
            (start + DAY * 2, false, true),
            (start + DAY * 2, true, false),
            (start + DAY * 9, true, false),
        ] {
            assert_eq!(schedule.due(&asked_at(now), || has_run, now), is_due);
        }
        let quiet = Calls::new(start);
        assert!(
            !schedule.due(&quiet, || true, start + DAY),
            "a run is at work"
        );
    }

    #[test]
    fn a_cleanup_that_ran_moves_the_next_one_a_day_on() {
        let start = Instant::now();
        let calls = Calls::new(start);
        let mut schedule = Schedule::new(Rhythm::DAILY, start);
        let first = start + DAY;
        assert!(schedule.due(&calls, || false, first));
        schedule.ran(first);
        assert!(
            !schedule.due(&calls, || false, first + DAY - SECOND),
            "the day has not passed since"
        );
        assert!(schedule.due(&calls, || false, first + DAY), "the next day");
    }
}
