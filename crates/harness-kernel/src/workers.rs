//! Which workers live (decision 0002, "A lost worker"). The sign of life of a worker is its connection: a process that
//! dies, however it dies, loses its sockets, and the system tells the kernel at once. No clock of a worker is asked, and
//! a worker that is only slow, or stopped for a while, keeps its connection and with it its run.
//!
//! The kernel keeps this in memory only. After a restart every run token is useless, so no worker of an earlier start
//! can hold a run, and an empty list is the truth.

use crate::app::App;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// A worker without a connection counts as alive for this long, so that it can start, or connect again.
pub const GRACE: Duration = Duration::from_secs(5);

/// The signs of life of one lease.
#[derive(Debug, Clone, Copy)]
struct Life {
    /// The connections that are open with a token of this lease.
    open: usize,
    /// When its token was given, or its last connection ended.
    last: Instant,
}

impl Life {
    fn lives(&self, now: Instant) -> bool {
        self.open > 0 || now.saturating_duration_since(self.last) < GRACE
    }
}

/// The leases of this start that had a sign of life. A lease is a run with its epoch.
#[derive(Debug, Default)]
pub struct Workers {
    leases: Mutex<HashMap<(String, i64), Life>>,
    /// See `giving`.
    giving: Mutex<()>,
}

impl Workers {
    /// Held by a call that gives a run to somebody or closes a lost one, from before it asks until the new lease has its sign of
    /// life. Between the commit of the new lease and that sign the run looks lost, and the next caller would take it again.
    pub fn giving(&self) -> MutexGuard<'_, ()> {
        self.giving.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A token of this lease was given to somebody, who has not connected yet.
    pub fn expect(&self, run_id: &str, epoch: i64, now: Instant) {
        self.change(run_id, epoch, now, |_| {});
    }

    /// True when the lease has no open connection, and had no sign of life for `GRACE`.
    pub fn lost(&self, run_id: &str, epoch: i64, now: Instant) -> bool {
        self.lock()
            .get(&(run_id.to_owned(), epoch))
            .is_none_or(|life| !life.lives(now))
    }

    /// The runs with a sign of life. One that has just ended may still be among them.
    pub fn live(&self, now: Instant) -> Vec<String> {
        self.lock()
            .iter()
            .filter(|(_, life)| life.lives(now))
            .map(|((run_id, _), _)| run_id.clone())
            .collect()
    }

    fn change(&self, run_id: &str, epoch: i64, now: Instant, change: impl FnOnce(&mut Life)) {
        let mut leases = self.lock();
        // What is lost is as good as unknown, so the list holds no more than the leases of the last seconds.
        leases.retain(|_, life| life.lives(now));
        let life = leases
            .entry((run_id.to_owned(), epoch))
            .or_insert(Life { open: 0, last: now });
        life.last = now;
        change(life);
    }

    /// The list. No code can panic while it holds the lock, so a poisoned lock holds a whole list.
    fn lock(&self) -> MutexGuard<'_, HashMap<(String, i64), Life>> {
        self.leases.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One open connection of a worker. The lease has its sign of life until this is dropped, however the connection ends.
pub struct Presence {
    app: Arc<App>,
    run_id: String,
    epoch: i64,
}

impl Presence {
    pub fn new(app: &Arc<App>, run_id: &str, epoch: i64) -> Self {
        app.workers
            .change(run_id, epoch, Instant::now(), |life| life.open += 1);
        Self {
            app: Arc::clone(app),
            run_id: run_id.to_owned(),
            epoch,
        }
    }
}

impl Drop for Presence {
    fn drop(&mut self) {
        self.app
            .workers
            .change(&self.run_id, self.epoch, Instant::now(), |life| {
                life.open = life.open.saturating_sub(1);
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lease_without_a_sign_of_life_is_lost_and_a_new_token_gives_it_time() {
        let workers = Workers::default();
        let start = Instant::now();
        assert!(workers.lost("run-a", 0, start), "nobody ever held it");
        workers.expect("run-a", 0, start);
        assert!(!workers.lost("run-a", 0, start));
        assert!(!workers.lost("run-a", 0, start + GRACE - Duration::from_millis(1)));
        assert!(workers.lost("run-a", 0, start + GRACE));
        assert!(
            workers.lost("run-a", 1, start),
            "the life of one epoch says nothing about another"
        );
    }

    #[test]
    fn an_open_connection_keeps_the_lease_however_long_it_is_silent() {
        let workers = Workers::default();
        let start = Instant::now();
        workers.change("run-a", 0, start, |life| life.open += 2);
        let later = start + GRACE * 1000;
        assert!(!workers.lost("run-a", 0, later));
        workers.change("run-a", 0, later, |life| life.open -= 1);
        assert!(
            !workers.lost("run-a", 0, later + GRACE * 10),
            "one of two connections is still open"
        );
        workers.change("run-a", 0, later, |life| life.open -= 1);
        assert!(!workers.lost("run-a", 0, later), "it may connect again");
        assert!(workers.lost("run-a", 0, later + GRACE));
    }

    #[test]
    fn the_list_forgets_what_is_lost_and_keeps_what_lives() {
        let workers = Workers::default();
        let start = Instant::now();
        workers.change("run-open", 0, start, |life| life.open += 1);
        for index in 0..100 {
            workers.expect(&format!("run-{index}"), 0, start);
        }
        workers.expect("run-new", 0, start + GRACE);
        assert_eq!(workers.lock().len(), 2);
        assert!(!workers.lost("run-open", 0, start + GRACE));
    }
}
