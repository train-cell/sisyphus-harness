//! Away mode (plan §13): the owner leaves, the machine stays awake, and only named work begins by itself. It gives no right to
//! anything. It ends at its time, on a low battery, when somebody ends it, and with the kernel.
//!
//! It lives in memory. After a restart it is off, because nobody can say what happened in between.

use crate::error::{Code, GuardError, Result};
use crate::limits::Cap;
use crate::pressure::Battery;
use harness_trust::sandbox::only_streams;
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};

const CAFFEINATE: &str = "/usr/bin/caffeinate";
const LONGEST_REASON: usize = 200;
/// Whoever is away for longer says it again.
const LONGEST_MS: i64 = 7 * 24 * 3600 * 1000;

/// Now, on two clocks. A person can set the one on the wall. The other one only goes on, and stands still during sleep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Moment {
    pub wall_ms: i64,
    pub steady_ms: u64,
}

/// Work that begins without a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Work {
    /// Jobs of the schedule.
    Cron,
    /// Experiments of the harness on itself.
    Trials,
}

/// What the owner asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub until_ms: i64,
    /// Everything that is not named waits.
    pub may_run: Vec<Work>,
    /// The most that all runs together use until the end.
    pub limit: Cap,
    /// The owner's own words, for whoever looks at the machine meanwhile.
    pub reason: Option<String>,
}

/// Why it is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ended {
    Time,
    Battery,
    Person,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Status {
    pub is_on: bool,
    pub since_ms: Option<i64>,
    pub until_ms: Option<i64>,
    pub may_run: Vec<Work>,
    pub limit: Cap,
    pub reason: Option<String>,
    /// True while the program that stops the machine from sleeping runs.
    pub keeps_awake: bool,
    /// How the last away mode of this kernel ended.
    pub ended: Option<Ended>,
    /// When it did. A word that the owner sent before that is older than the end.
    pub ended_ms: Option<i64>,
}

/// The program that keeps the machine awake.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Keeper {
    Program(PathBuf, Vec<OsString>),
    /// This system has none that the kernel knows.
    NotSupported,
}

impl Keeper {
    /// `caffeinate -di` on macOS.
    #[must_use]
    pub fn of_this_machine() -> Self {
        if cfg!(target_os = "macos") {
            Self::called(CAFFEINATE)
        } else {
            Self::NotSupported
        }
    }

    /// A program that is called as `caffeinate` is. `-w` ends it with this process, also when this process is killed.
    #[must_use]
    pub fn called(program: impl Into<PathBuf>) -> Self {
        let own = std::process::id().to_string();
        Self::Program(program.into(), vec!["-di".into(), "-w".into(), own.into()])
    }

    fn start(&self) -> Result<Option<Child>> {
        let Self::Program(program, arguments) = self else {
            return Ok(None);
        };
        let mut command = Command::new(program);
        // It lives for hours, and with a pipe of a command it would keep that command waiting.
        only_streams(&mut command);
        command
            .args(arguments)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(Some)
            .map_err(|_| {
                GuardError::new(
                    Code::Unavailable,
                    "the program that keeps this machine awake does not start",
                )
            })
    }
}

#[derive(Debug)]
struct Mode {
    plan: Plan,
    since_ms: i64,
    /// The end on the clock that nobody can set.
    steady_end_ms: u64,
    /// Where the list of reservations ended when it began.
    place: i64,
    child: Option<Child>,
}

impl Drop for Mode {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            stop(child);
        }
    }
}

fn stop(child: &mut Child) {
    // intentionally ignored: it fails only when the program has ended already.
    let _ = child.kill();
    // intentionally ignored: it fails only when somebody has asked for the end before.
    let _ = child.wait();
}

#[derive(Debug, Default)]
struct State {
    mode: Option<Mode>,
    ended: Option<(Ended, i64)>,
}

/// The away mode of one kernel.
#[derive(Debug)]
pub struct Away {
    keeper: Keeper,
    state: Mutex<State>,
}

impl State {
    fn end(&mut self, why: Ended, wall_ms: i64) {
        // Dropping the mode stops its program.
        if self.mode.take().is_some() {
            self.ended = Some((why, wall_ms));
        }
    }

    fn status(&self) -> Status {
        let mode = self.mode.as_ref();
        Status {
            is_on: mode.is_some(),
            since_ms: mode.map(|mode| mode.since_ms),
            until_ms: mode.map(|mode| mode.plan.until_ms),
            may_run: mode.map_or_else(Vec::new, |mode| mode.plan.may_run.clone()),
            limit: mode.map(|mode| mode.plan.limit).unwrap_or_default(),
            reason: mode.and_then(|mode| mode.plan.reason.clone()),
            keeps_awake: mode.is_some_and(|mode| mode.child.is_some()),
            ended: self.ended.map(|(why, _)| why),
            ended_ms: self.ended.map(|(_, wall_ms)| wall_ms),
        }
    }
}

impl Away {
    #[must_use]
    pub fn new(keeper: Keeper) -> Self {
        Self {
            keeper,
            state: Mutex::new(State::default()),
        }
    }

    /// The state as it is now. Whoever asks anything asks this first, so a mode whose time is over is never seen.
    fn now(&self, now: Moment, battery: Battery) -> MutexGuard<'_, State> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(mode) = &mut state.mode else {
            return state;
        };
        if now.wall_ms >= mode.plan.until_ms || now.steady_ms >= mode.steady_end_ms {
            // Nobody may have looked for hours, while the machine slept.
            let end = now.wall_ms.min(mode.plan.until_ms);
            state.end(Ended::Time, end);
        } else if battery.is_low() {
            state.end(Ended::Battery, now.wall_ms);
        } else {
            let is_running = mode
                .child
                .as_mut()
                .is_some_and(|child| matches!(child.try_wait(), Ok(None)));
            if !is_running {
                // Somebody stopped the program. When it does not start again, the status says so.
                mode.child = self.keeper.start().unwrap_or(None);
            }
        }
        state
    }

    /// Begins it, or changes the one that is on. `place` is the end of the list of reservations.
    pub fn begin(&self, plan: Plan, now: Moment, battery: Battery, place: i64) -> Result<Status> {
        let left_ms = plan
            .until_ms
            .checked_sub(now.wall_ms)
            .filter(|left| (1..=LONGEST_MS).contains(left))
            .and_then(|left| u64::try_from(left).ok())
            .ok_or_else(|| {
                GuardError::new(
                    Code::InvalidInput,
                    "away mode ends between now and seven days from now",
                )
            })?;
        let is_plain = |text: &String| {
            (1..=LONGEST_REASON).contains(&text.chars().count())
                && !text.chars().any(char::is_control)
        };
        if !plan.reason.as_ref().is_none_or(is_plain) {
            return Err(GuardError::new(
                Code::InvalidInput,
                "a reason is one line with one to 200 characters",
            ));
        }
        if battery.is_low() {
            return Err(GuardError::new(
                Code::AwayRefused,
                "the battery is too low for away mode, or it cannot be read",
            ));
        }
        let mut state = self.now(now, battery);
        let steady_end_ms = now.steady_ms.saturating_add(left_ms);
        if let Some(mode) = &mut state.mode {
            mode.plan = plan;
            mode.steady_end_ms = steady_end_ms;
        } else {
            let child = self.keeper.start()?;
            state.mode = Some(Mode {
                plan,
                since_ms: now.wall_ms,
                steady_end_ms,
                place,
                child,
            });
            state.ended = None;
        }
        Ok(state.status())
    }

    /// A person comes back, or the kernel stops.
    pub fn end(&self, now: Moment) -> Status {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.end(Ended::Person, now.wall_ms);
        state.status()
    }

    /// How it is now. The kernel looks every few seconds, so that the program ends in time also when nobody asks.
    pub fn look(&self, now: Moment, battery: Battery) -> Status {
        self.now(now, battery).status()
    }

    /// Asked before work that nobody waits for.
    pub fn allow(&self, work: Work, now: Moment, battery: Battery) -> Result<()> {
        match &self.now(now, battery).mode {
            Some(mode) if !mode.plan.may_run.contains(&work) => Err(GuardError::new(
                Code::AwayRefused,
                "the owner is away and did not name this kind of work",
            )),
            _ => Ok(()),
        }
    }

    /// The limit of the mode that is on, and the place in the list of reservations from which it counts.
    pub fn limit(&self, now: Moment, battery: Battery) -> Option<(i64, Cap)> {
        self.now(now, battery)
            .mode
            .as_ref()
            .map(|mode| (mode.place, mode.plan.limit))
    }

    /// The process that keeps the machine awake.
    pub fn keeper_pid(&self) -> Option<u32> {
        let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.mode.as_ref()?.child.as_ref().map(Child::id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Never started by a test: it would keep the screen of whoever runs the tests on.
    #[test]
    #[cfg(target_os = "macos")]
    fn on_a_mac_it_is_the_program_of_the_plan_bound_to_this_process() {
        let own = std::process::id().to_string();
        assert_eq!(
            Keeper::of_this_machine(),
            Keeper::Program(
                "/usr/bin/caffeinate".into(),
                vec!["-di".into(), "-w".into(), own.into()]
            )
        );
    }
}
