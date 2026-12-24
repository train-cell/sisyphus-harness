//! Maintenance of the store: the cleanup of content that nothing refers to any more, and of the command log past its
//! retention. It runs at each start, and once a day while no client is connected (decision 0002). A failed cleanup
//! is logged, and the kernel goes on.
//!
//! The daily rule takes the time as a parameter (`Schedule::due`, `Schedule::ran`), so a test drives the clock
//! instead of waiting a day.

use std::time::{Duration, Instant};

use crate::app::App;
use crate::logs;
use harness_ledger::blobs::GRACE_SECONDS;

/// How often the cleanup runs while the kernel is idle.
pub const DAILY: Duration = Duration::from_secs(24 * 60 * 60);

/// When the daily cleanup last ran, and whether it is due.
#[derive(Debug, Clone, Copy)]
pub struct Schedule {
    last: Instant,
}

impl Schedule {
    /// A schedule whose last cleanup was at `now`: the next daily cleanup is a day later.
    pub fn new(now: Instant) -> Self {
        Self { last: now }
    }

    /// True when a day has passed since the last cleanup, and no client is connected.
    pub fn due(&self, clients: usize, now: Instant) -> bool {
        clients == 0 && now.saturating_duration_since(self.last) >= DAILY
    }

    /// Records that a cleanup ran at `now`.
    pub fn ran(&mut self, now: Instant) {
        self.last = now;
    }
}

/// Removes the content of the store that no reference holds, past the grace, and the command log and the messages of the outbox past their
/// retention. The rows go first, then their files, then any file with no row. A kill in between loses no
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_daily_cleanup_is_due_only_when_idle_and_a_day_has_passed() {
        let start = Instant::now();
        let schedule = Schedule::new(start);
        assert!(
            !schedule.due(0, start + DAILY - Duration::from_secs(1)),
            "not a day yet"
        );
        assert!(schedule.due(0, start + DAILY), "a day, and no client");
        assert!(!schedule.due(1, start + DAILY * 3), "a client is connected");
    }

    #[test]
    fn a_cleanup_that_ran_moves_the_next_one_a_day_on() {
        let start = Instant::now();
        let mut schedule = Schedule::new(start);
        let first = start + DAILY;
        assert!(schedule.due(0, first));
        schedule.ran(first);
        assert!(
            !schedule.due(0, first + DAILY - Duration::from_secs(1)),
            "the day has not passed since"
        );
        assert!(schedule.due(0, first + DAILY), "the next day");
    }
}
