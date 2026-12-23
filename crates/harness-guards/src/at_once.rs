//! How much may work at the same time on this machine (plan Appendix J1): the lower one of what was measured and what there is room
//! for now. A measurement comes from another program, so it never counts for more than this machine can hold by its cores and
//! its memory. Without one the numbers are careful.
//!
//! No number of `AtOnce` is zero but `cron_jobs`: one command, one run and one test always find a place, however bad it is. A
//! job of the calendar waits.

use crate::pressure::{Level, Reading, reasons};
use serde::Serialize;

const MIB: u64 = 1 << 20;
const GIB: u64 = 1 << 30;
/// What the system and the programs of the owner keep: this much, or a quarter of the memory when that is more.
const RESERVE: u64 = 4 * GIB;
/// Nobody knows the memory, so it counts as a small one.
const UNKNOWN_MEMORY: u64 = 4 * GIB;
/// What one of each needs at least. Most need more, so this is a bound and no plan. A test or a build is a command too, and nobody
/// knows which command will be one.
const RUN_BYTES: u64 = 512 * MIB;
const COMMAND_BYTES: u64 = GIB;
/// Two programs wait for each core on average, so everything takes about three times as long.
const OVERLOADED: f64 = 2.0;

/// How many of each may work at the same time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct AtOnce {
    pub runs: u32,
    pub sandboxes: u32,
    pub test_jobs: u32,
    pub cron_jobs: u32,
}

/// What the numbers of a machine depend on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Machine {
    pub cores: u32,
    /// `None` when the system does not say.
    pub memory_bytes: Option<u64>,
}

impl Machine {
    /// This machine, with the memory that its sensors gave.
    #[must_use]
    pub fn of(reading: &Reading) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            cores: u32::try_from(cores).unwrap_or(u32::MAX),
            memory_bytes: reading.memory_total_bytes,
        }
    }

    /// Nobody measured. A run mostly waits for its model, so four of them fit a small machine too.
    #[must_use]
    pub fn careful(self) -> AtOnce {
        self.at_most(AtOnce {
            runs: self.cores.clamp(4, 8),
            sandboxes: (self.cores / 2).clamp(2, 8),
            test_jobs: (self.cores / 4).clamp(1, 4),
            cron_jobs: 1,
        })
    }

    /// The largest model that this machine can hold when nothing else of the harness works, or `None` when the system does not say
    /// how much memory there is.
    #[must_use]
    pub fn most_model_bytes(self) -> Option<u64> {
        self.memory_bytes.map(spare)
    }

    /// These numbers, but none higher than this machine can hold, and none lower than one.
    #[must_use]
    pub fn at_most(self, wanted: AtOnce) -> AtOnce {
        // The runs and their commands work at the same time, so each of the two gets one half.
        let half = spare(self.memory_bytes.unwrap_or(UNKNOWN_MEMORY)) / 2;
        let fit = |each: u64| u32::try_from(half / each).unwrap_or(u32::MAX);
        let runs = wanted
            .runs
            .min(self.cores.saturating_mul(2))
            .min(fit(RUN_BYTES))
            .max(1);
        AtOnce {
            runs,
            sandboxes: wanted
                .sandboxes
                .min(self.cores)
                .min(fit(COMMAND_BYTES))
                .max(1),
            test_jobs: wanted
                .test_jobs
                .min(self.cores)
                .min(fit(COMMAND_BYTES))
                .max(1),
            // Each of them is a run.
            cron_jobs: wanted.cron_jobs.min(runs).max(1),
        }
    }
}

/// What of the memory is there for the harness.
fn spare(total: u64) -> u64 {
    total - RESERVE.min(total / 2).max(total / 4)
}

/// How much of the numbers counts now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Share {
    All,
    Half,
    One,
}

impl Share {
    /// What nobody can say counts as bad, except heat: many machines say nothing about it.
    fn of(reading: &Reading) -> Self {
        let critical = Some(Level::Critical);
        if reading.memory == critical || reading.heat == critical {
            return Self::One;
        }
        let is_calm = reading.memory == Some(Level::Normal)
            && reading.heat != Some(Level::Warning)
            && reading.load_per_core.is_some_and(|load| load < OVERLOADED);
        if is_calm { Self::All } else { Self::Half }
    }

    const fn take(self, number: u32) -> u32 {
        match self {
            Self::All => number,
            Self::Half => number.div_ceil(2),
            Self::One => 1,
        }
    }
}

impl AtOnce {
    /// What of these numbers counts at this moment. `foreground` is the number of runs that a person waits for.
    #[must_use]
    pub fn now(self, reading: &Reading, foreground: usize) -> Self {
        let share = Share::of(reading);
        let has_room = reasons(reading, foreground).is_empty();
        Self {
            runs: share.take(self.runs),
            sandboxes: share.take(self.sandboxes),
            test_jobs: share.take(self.test_jobs),
            cron_jobs: if has_room { self.cron_jobs } else { 0 },
        }
    }
}
