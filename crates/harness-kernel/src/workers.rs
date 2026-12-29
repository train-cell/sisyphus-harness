//! Which workers live (decision 0002, "A lost worker"). The sign of life of a worker is its connection: a process that
//! dies, however it dies, loses its sockets, and the system tells the kernel at once. No clock of a worker is asked, and
//! a worker that is only slow, or stopped for a while, keeps its connection and with it its run.
//!
//! The kernel keeps this in memory only. After a restart every run token is useless, so no worker of an earlier start
//! can hold a run, and an empty list is the truth.

use crate::app::App;
use harness_ledger::LedgerError;
use std::collections::{BTreeSet, HashMap};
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
    ended: Mutex<Ended>,
}

/// The leases of runs that ended in this start, as long as their worker may still say what came of its effects.
#[derive(Debug, Default)]
struct Ended {
    leases: BTreeSet<(String, i64)>,
    /// When the ledger last refused to write down what the lost ones left open.
    refused: Option<Instant>,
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

    /// Those of these leases, as the ledger has just shown them, that are lost: what `run.take_over` would give away now. One that looks lost
    /// can be one that somebody gets in this moment (`giving`), so it is asked again when that is done. When none looks lost nobody waits.
    pub fn lost_among<'a>(
        &self,
        leases: impl Iterator<Item = (&'a str, i64)>,
    ) -> BTreeSet<&'a str> {
        let is_lost = |(run_id, epoch): &(&str, i64)| self.lost(run_id, *epoch, Instant::now());
        let mut lost: Vec<_> = leases.filter(is_lost).collect();
        if !lost.is_empty() {
            drop(self.giving());
            lost.retain(is_lost);
        }
        lost.into_iter().map(|(run_id, _)| run_id).collect()
    }

    /// The runs with a sign of life. One that has just ended may still be among them.
    pub fn live(&self, now: Instant) -> Vec<String> {
        self.lock()
            .iter()
            .filter(|(_, life)| life.lives(now))
            .map(|((run_id, _), _)| run_id.clone())
            .collect()
    }

    /// A run has ended. Its effects may still be open, and its worker may still live (`abandon_ended`).
    pub fn ended(&self, run_id: &str, epoch: i64) {
        self.ended_leases()
            .leases
            .insert((run_id.to_owned(), epoch));
    }

    fn ended_leases(&self) -> MutexGuard<'_, Ended> {
        self.ended.lock().unwrap_or_else(PoisonError::into_inner)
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

/// What the lost workers of ended runs left open becomes `unknown`, so that a person can say what came of it (`run.reconcile`) without
/// a new start of the kernel. The thread that writes beside the callers calls this again and again, and it asks the ledger only when a worker
/// is lost.
pub fn abandon_ended(app: &App) {
    let now = Instant::now();
    let is_over = |run_id: &str, epoch: i64| {
        // A command that ends with its run still writes down how it ended, also when no worker was there to ask for it.
        app.workers.lost(run_id, epoch, now) && !app.guards.has_command(run_id)
    };
    let (over, refused) = {
        let ended = app.workers.ended_leases();
        // While an attempt waits for a busy ledger, nobody else in the kernel can write. So there is some time between two attempts.
        if ended
            .refused
            .is_some_and(|at| now.saturating_duration_since(at) < GRACE)
        {
            return;
        }
        let over = ended.leases.iter();
        let over = over.filter(|(run_id, epoch)| is_over(run_id, *epoch));
        (over.cloned().collect::<Vec<_>>(), ended.refused)
    };
    if over.is_empty() {
        return;
    }
    let _giving = app.workers.giving();
    let mut refused_now = None;
    for lease in over {
        let mut waits = false;
        let abandoned = harness_ledger::runs::abandon_ended(&app.ledger, &lease.0, |record| {
            waits = !is_over(&record.run_id, record.lease_epoch);
            !waits
        });
        if let Err(error) = abandoned {
            if refused.or(refused_now).is_none() {
                let text = format!(
                    "the effects of an ended run stay open, and the kernel tries again: {}",
                    error.code()
                );
                crate::logs::line(&app.home, &text);
            }
            refused_now = Some(Instant::now());
            if matches!(error, LedgerError::Locked) {
                break;
            }
            continue;
        }
        // A worker that came back in this moment kept its effects, and it can be lost again.
        if !waits {
            app.workers.ended_leases().leases.remove(&lease);
        }
    }
    app.workers.ended_leases().refused = refused_now;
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
