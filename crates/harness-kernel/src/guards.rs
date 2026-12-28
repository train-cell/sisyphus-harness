//! What the kernel keeps of `harness-guards` while it runs: the switches, the locks of each connection, the sensors, away mode
//! and the commands that run in a sandbox now.

use crate::errors::KernelError;
use crate::room::Places;
use harness_guards::autopromote::AutoPromote;
use harness_guards::away::{Away, Keeper, Moment, Work};
use harness_guards::killswitch::{KillSwitch, Part};
use harness_guards::locks::{Held, LockName, Locks, Request};
use harness_guards::pressure::{self, Reading, Sensors};
use harness_guards::{GuardError, seal};
use harness_ledger::clock::utc_before;
use harness_ledger::{Ledger, LedgerError, effects, runs};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_trust::sandbox::Stop;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// A reading of the machine is good for this long, so that many questions at once cost one.
const FRESH: Duration = Duration::from_secs(1);
/// A run of a person without a sign of life for this long does not hold the background up.
const FOREGROUND_SECONDS: i64 = 15 * 60;
/// Away mode and the end of approvals are looked at this often.
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// How long a stop waits for the commands in the sandbox: their grace, and the time to end every process of theirs. The clients wait longer
/// than this (`AFTER_OLD_COMMANDS` in packages/protocol/src/client/table/shape.ts). A caller that gives up before asks again with the same
/// `command_id`, and that answer waits for the same end.
const SANDBOX_END: Duration = Duration::from_secs(25);

/// A command that runs now.
#[derive(Debug)]
struct Running {
    run_id: String,
    /// The lease of the worker that asked for it.
    lease_epoch: i64,
    /// The key of its call, so that a second equal call does not begin it again.
    call: String,
    stop: Stop,
    /// What the owner has opened for it beside its project, by the real places.
    opened: Vec<PathBuf>,
    /// The effect that it is for its run, once that is written down.
    effect_id: Option<String>,
    /// The real folder of its project, and what it does there.
    works: Option<(PathBuf, Hand)>,
}

/// What a command does in its project.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hand {
    Reads,
    Changes,
    /// A container that only reads.
    Container,
    ContainerThatChanges,
}

impl Hand {
    const fn is_container(self) -> bool {
        matches!(self, Self::Container | Self::ContainerThatChanges)
    }

    const fn changes(self) -> bool {
        matches!(self, Self::Changes | Self::ContainerThatChanges)
    }

    /// Docker opens each place of the project by its name, some time after the kernel has looked at it. Whoever can change the project could
    /// lead that name to a folder outside meanwhile.
    const fn disturbs(self, other: Self) -> bool {
        self.is_container() && other.changes() || other.is_container() && self.changes()
    }
}

#[derive(Debug, Default)]
struct Commands {
    running: BTreeMap<u64, Running>,
    /// How often everything of a run was stopped.
    stops: BTreeMap<String, u64>,
    /// The last lease of a run whose commands were ended for good.
    ended: BTreeMap<String, i64>,
    /// The kernel stops, so nothing begins any more.
    is_closed: bool,
}

/// The effects of commands that have ended while the ledger took no word of it.
#[derive(Debug, Default)]
struct Unwritten {
    effects: Vec<String>,
    tried: Option<Instant>,
}

/// Locks that were taken together. One program may carry the calls of many runs over one connection, so the owner that it names
/// counts too, and the end of the connection ends all of them.
#[derive(Debug)]
struct Hold {
    connection: u64,
    owner: String,
    since_ms: i64,
    held: Held,
}

/// Who holds a lock now, in the words that they gave themselves, and since when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    pub owner: String,
    pub since_ms: i64,
}

impl Hold {
    fn is_of(&self, connection: u64, owner: &str) -> bool {
        self.connection == connection && self.owner == owner
    }
}

#[derive(Debug)]
pub struct Guards {
    pub kill_switch: KillSwitch,
    pub auto_promote: AutoPromote,
    pub away: Away,
    locks: Locks,
    /// Every lock with the connection that took it.
    held: Mutex<Vec<Hold>>,
    connections: AtomicU64,
    sensors: Box<dyn Sensors>,
    last_reading: Mutex<Option<(Instant, Reading)>>,
    begin: Instant,
    looked: Mutex<Instant>,
    /// Shared with each `Entry`, so that a job can keep its command in the list after the request that began it has ended.
    commands: Arc<Mutex<Commands>>,
    unwritten: Mutex<Unwritten>,
    /// The places for the commands in the sandbox (`room.rs`).
    pub places: Places,
}

/// The program that keeps this machine awake. A debug build has none unless it is told one, so that no test keeps a screen on, and it calls
/// that one as a release build calls the real one. A release build never asks the environment.
fn keeper() -> Keeper {
    if !cfg!(debug_assertions) {
        return Keeper::of_this_machine();
    }
    std::env::var_os("HARNESS_KEEP_AWAKE").map_or(Keeper::NotSupported, Keeper::called)
}

/// The sensors of this machine. For a debug build a test can describe another one, in the files that Linux has.
fn sensors() -> Box<dyn Sensors> {
    if cfg!(debug_assertions)
        && let Some(folder) = std::env::var_os("HARNESS_SENSORS")
    {
        return Box::new(pressure::linux::Files::below(Path::new(&folder)));
    }
    pressure::of_this_machine()
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A command in the sandbox. It leaves the list when this value ends. A job keeps it until its own end, so it may move to a thread.
#[derive(Debug)]
pub struct Entry {
    commands: Arc<Mutex<Commands>>,
    number: u64,
    pub stop: Stop,
}

impl Entry {
    /// Says what the command has open from now on until it has ended. See [`Guards::has_open`].
    pub fn opens(&self, folders: Vec<PathBuf>) {
        if let Some(running) = locked(&self.commands).running.get_mut(&self.number) {
            running.opened = folders;
        }
    }

    /// Says what the command does in the folder of its project from now on until it has ended. A container and a command that can change the
    /// same folder do not work at the same time, so the second one is told to come again.
    pub fn works_in(&self, folder: &Path, hand: Hand) -> Result<(), KernelError> {
        let mut commands = locked(&self.commands);
        let is_disturbed = commands.running.iter().any(|(number, other)| {
            let works = other.works.as_ref();
            *number != self.number
                && works.is_some_and(|(place, theirs)| {
                    hand.disturbs(*theirs) && crate::places::overlap(folder, place)
                })
        });
        if is_disturbed {
            return Err(KernelError::paused(if hand.is_container() {
                "a command that can change this project still runs, so no container starts here; ask again when it has ended"
            } else {
                "a container works in this project, so no command that can change it starts; ask again when it has ended"
            }));
        }
        if let Some(running) = commands.running.get_mut(&self.number) {
            running.works = Some((folder.to_path_buf(), hand));
        }
        Ok(())
    }

    /// Says which effect the command is. See [`Guards::effects_running`].
    pub fn is_effect(&self, effect_id: &str) {
        if let Some(running) = locked(&self.commands).running.get_mut(&self.number) {
            running.effect_id = Some(effect_id.to_owned());
        }
    }
}

impl Drop for Entry {
    fn drop(&mut self) {
        locked(&self.commands).running.remove(&self.number);
    }
}

impl Guards {
    pub fn open(home: &Path) -> Result<Self, GuardError> {
        let checkout = std::env::current_exe()
            .ok()
            .and_then(|program| seal::checkout_of(&program));
        Ok(Self {
            kill_switch: KillSwitch::of(home),
            auto_promote: AutoPromote::of(home, checkout),
            away: Away::new(keeper()),
            locks: Locks::open(home)?,
            held: Mutex::default(),
            connections: AtomicU64::new(0),
            sensors: sensors(),
            last_reading: Mutex::new(None),
            begin: Instant::now(),
            looked: Mutex::new(Instant::now()),
            commands: Arc::default(),
            unwritten: Mutex::default(),
            places: Places::default(),
        })
    }

    /// The number of a new connection.
    pub fn connection(&self) -> u64 {
        self.connections.fetch_add(1, Ordering::Relaxed)
    }

    /// Who holds this lock through this kernel. It only looks: the lock is not touched, so a look never keeps anybody from taking it. Every lock of
    /// a home is taken through the one kernel of the home, so a lock that nobody holds here is free.
    pub fn holder(&self, name: &LockName) -> Option<Holder> {
        locked(&self.held)
            .iter()
            .find(|hold| hold.held.names().contains(name))
            .map(|hold| Holder {
                owner: hold.owner.clone(),
                since_ms: hold.since_ms,
            })
    }

    /// Takes locks for an owner on a connection. False when this owner holds all of them there already.
    pub fn acquire(
        &self,
        (connection, owner, now_ms): (u64, &str, i64),
        names: &[LockName],
        wait: Duration,
        give_up: &dyn Fn() -> bool,
    ) -> Result<bool, GuardError> {
        let own: Vec<LockName> = locked(&self.held)
            .iter()
            .filter(|hold| hold.is_of(connection, owner))
            .flat_map(|hold| hold.held.names().to_vec())
            .collect();
        if !names.is_empty() && names.iter().all(|name| own.contains(name)) {
            return Ok(false);
        }
        let held = self.locks.acquire(&Request {
            names,
            already_held: &own,
            owner,
            wait,
            give_up,
        })?;
        locked(&self.held).push(Hold {
            connection,
            owner: owner.to_owned(),
            since_ms: now_ms,
            held,
        });
        Ok(true)
    }

    /// Lets go of locks that an owner took together. False when it holds no such set on this connection.
    pub fn release(&self, (connection, owner): (u64, &str), names: &[LockName]) -> bool {
        let mut names = names.to_vec();
        names.sort();
        names.dedup();
        let mut all = locked(&self.held);
        let found = all
            .iter()
            .position(|hold| hold.is_of(connection, owner) && hold.held.names() == names);
        found.map(|place| all.remove(place)).is_some()
    }

    /// The connection has ended, and so has whoever held its locks.
    pub fn release_all(&self, connection: u64) {
        locked(&self.held).retain(|hold| hold.connection != connection);
    }

    /// The machine as it was at most a second ago.
    pub fn reading(&self) -> Reading {
        let mut last = locked(&self.last_reading);
        if let Some((at, reading)) = *last
            && at.elapsed() < FRESH
        {
            return reading;
        }
        let reading = self.sensors.read();
        *last = Some((Instant::now(), reading));
        reading
    }

    pub fn moment(&self, ledger: &Ledger) -> Moment {
        Moment {
            wall_ms: ledger.now_ms(),
            steady_ms: u64::try_from(self.begin.elapsed().as_millis()).unwrap_or(u64::MAX),
        }
    }

    /// The runs that a person waits for.
    pub fn foreground(ledger: &Ledger) -> harness_ledger::Result<usize> {
        runs::foreground(ledger, &utc_before(ledger.now_ms(), FOREGROUND_SECONDS))
    }

    /// Asked before work that nobody waits for: did the owner allow it while away, and does the machine have room?
    pub fn allow_background(&self, ledger: &Ledger, work: Work) -> Result<(), KernelError> {
        let reading = self.reading();
        self.away
            .allow(work, self.moment(ledger), reading.battery)?;
        let foreground = Self::foreground(ledger)?;
        Ok(pressure::allow_background(&reading, foreground)?)
    }

    /// Asked before each command of a run. Work of the harness on itself stops here at its next command when the switch of its part was turned
    /// off, or when the machine or the owner needs the room.
    pub fn allow_command(&self, ledger: &Ledger, run_id: &str) -> Result<(), KernelError> {
        let origins = runs::origins(ledger, run_id)?;
        let is_from = |origin: OriginId| origins.contains(&origin);
        if is_from(OriginId::EvolveTrial) {
            self.kill_switch.allows(Part::Evolution)?;
        }
        if is_from(OriginId::GrowthTrial) {
            self.kill_switch.allows(Part::Growth)?;
        }
        if [
            OriginId::EvolveTrial,
            OriginId::GrowthTrial,
            OriginId::CuratorJob,
        ]
        .into_iter()
        .any(is_from)
        {
            self.allow_background(ledger, Work::Trials)?;
        }
        Ok(())
    }

    /// Called again and again by the loop of the server. True when it is time to look at the programs and the requests of the runs too.
    pub fn look(&self, ledger: &Ledger) -> bool {
        let mut looked = locked(&self.looked);
        if looked.elapsed() < LOOK_EVERY {
            return false;
        }
        *looked = Instant::now();
        self.away.look(self.moment(ledger), self.reading().battery);
        true
    }

    /// How often everything of this run was stopped until now.
    pub fn stops(&self, run_id: &str) -> u64 {
        locked(&self.commands)
            .stops
            .get(run_id)
            .copied()
            .unwrap_or(0)
    }

    /// Like `enter`, for something that was asked for when the run had been stopped `stops` times. A stop since then counts for it too,
    /// and so does the end of its lease. The answer is nothing then.
    pub fn enter_since(
        &self,
        stops: u64,
        run_id: &str,
        lease_epoch: i64,
        call: &str,
    ) -> Result<Option<Entry>, KernelError> {
        let commands = locked(&self.commands);
        let has_ended = commands
            .ended
            .get(run_id)
            .is_some_and(|last| lease_epoch <= *last);
        if has_ended || commands.stops.get(run_id).copied().unwrap_or(0) != stops {
            return Ok(None);
        }
        self.enter_in(commands, run_id, lease_epoch, call).map(Some)
    }

    /// Puts a command in the list of those that run. An equal call that still runs, or a kernel that stops, refuses it.
    pub fn enter(&self, run_id: &str, lease_epoch: i64, call: &str) -> Result<Entry, KernelError> {
        self.enter_in(locked(&self.commands), run_id, lease_epoch, call)
    }

    fn enter_in(
        &self,
        mut commands: MutexGuard<'_, Commands>,
        run_id: &str,
        lease_epoch: i64,
        call: &str,
    ) -> Result<Entry, KernelError> {
        if commands.is_closed {
            return Err(KernelError::paused("the kernel stops"));
        }
        if commands.running.values().any(|other| other.call == call) {
            return Err(KernelError::paused("this command still runs"));
        }
        let number = commands
            .running
            .keys()
            .next_back()
            .map_or(0, |last| last + 1);
        let stop = Stop::default();
        let running = Running {
            run_id: run_id.to_owned(),
            lease_epoch,
            call: call.to_owned(),
            stop: stop.clone(),
            opened: Vec::new(),
            effect_id: None,
            works: None,
        };
        commands.running.insert(number, running);
        Ok(Entry {
            commands: Arc::clone(&self.commands),
            number,
            stop,
        })
    }

    /// True while a command of this run runs, or has not yet written down how it ended.
    pub fn has_command(&self, run_id: &str) -> bool {
        let commands = locked(&self.commands);
        commands.running.values().any(|one| one.run_id == run_id)
    }

    /// The effects of the commands of a run that run, or have not yet written down how they ended.
    pub fn effects_running(&self, run_id: &str) -> Vec<String> {
        let commands = locked(&self.commands);
        let of_run = commands.running.values().filter(|one| one.run_id == run_id);
        of_run.filter_map(|one| one.effect_id.clone()).collect()
    }

    /// The command of this effect has ended, and the ledger took no word of it. Until it does, the places of the run stay taken.
    pub fn keep_end(&self, effect_id: &str) {
        locked(&self.unwritten).effects.push(effect_id.to_owned());
    }

    /// Writes down later what could not be written before: nobody knows how these commands ended. Called again and again by the thread that
    /// writes beside the callers. While an attempt waits for a busy ledger, nobody else in the kernel can write. So there is some time
    /// between two attempts.
    pub fn write_ends(&self, ledger: &Ledger) {
        let mut open = {
            let mut unwritten = locked(&self.unwritten);
            let is_early = unwritten.tried.is_some_and(|at| at.elapsed() < LOOK_EVERY);
            if unwritten.effects.is_empty() || is_early {
                return;
            }
            std::mem::take(&mut unwritten.effects)
        };
        let mut is_busy = false;
        open.retain(|effect_id| {
            let written = if is_busy {
                Err(LedgerError::Locked)
            } else {
                effects::give_up(ledger, effect_id)
            };
            is_busy = matches!(written, Err(LedgerError::Locked));
            written.is_err()
        });
        let mut unwritten = locked(&self.unwritten);
        unwritten.effects.append(&mut open);
        unwritten.tried = Some(Instant::now());
    }

    /// True when this folder lies in one that the owner has opened for a command that runs now, or holds one.
    pub fn has_open(&self, folder: &Path) -> bool {
        let commands = locked(&self.commands);
        let mut opened = commands.running.values().flat_map(|one| &one.opened);
        opened.any(|place| crate::places::overlap(folder, place))
    }

    /// Asks every command of a run to end. The answer says how many.
    pub fn stop_commands(&self, run_id: &str) -> usize {
        let mut commands = locked(&self.commands);
        *commands.stops.entry(run_id.to_owned()).or_insert(0) += 1;
        let mut asked = 0;
        for running in commands.running.values().filter(|one| one.run_id == run_id) {
            running.stop.now();
            asked += 1;
        }
        asked
    }

    /// Asks one command of a run to end, the one that was started with this command ID. The run goes on, and so do its other
    /// commands, so the stop counter of the run does not move. The answer says how many were asked (0 or 1, or more when a
    /// command ID was used by more than one principal).
    pub fn stop_command(&self, run_id: &str, command_id: &str) -> usize {
        let commands = locked(&self.commands);
        let mut asked = 0;
        for running in commands.running.values().filter(|one| one.run_id == run_id) {
            if running
                .call
                .rsplit_once('/')
                .is_some_and(|(_, id)| id == command_id)
            {
                running.stop.now();
                asked += 1;
            }
        }
        asked
    }

    /// Ends the commands of a run that were asked for under this lease or one before it, and waits until none is left. A command of a later
    /// lease goes on. `meanwhile` is called again and again. When one does not end, the answer is an error, and the caller asks again.
    pub fn end_commands(
        &self,
        run_id: &str,
        lease_epoch: i64,
        meanwhile: impl Fn(),
    ) -> Result<(), KernelError> {
        self.end_commands_within(SANDBOX_END, run_id, lease_epoch, meanwhile)
    }

    fn end_commands_within(
        &self,
        time: Duration,
        run_id: &str,
        lease_epoch: i64,
        meanwhile: impl Fn(),
    ) -> Result<(), KernelError> {
        let deadline = Instant::now() + time;
        {
            let mut commands = locked(&self.commands);
            let last = commands
                .ended
                .entry(run_id.to_owned())
                .or_insert(lease_epoch);
            *last = lease_epoch.max(*last);
        }
        loop {
            let mut are_left = false;
            for running in locked(&self.commands).running.values() {
                if running.run_id == run_id && running.lease_epoch <= lease_epoch {
                    running.stop.now();
                    are_left = true;
                }
            }
            if !are_left {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(KernelError::paused(
                    "a command of the worker before still runs; ask again with the same command_id",
                ));
            }
            meanwhile();
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// The end of the kernel: no command of it stays behind, and the machine may sleep again. False when a command did not end.
    pub fn close(&self, ledger: &Ledger) -> bool {
        self.away.end(self.moment(ledger));
        let deadline = Instant::now() + SANDBOX_END;
        loop {
            let mut commands = locked(&self.commands);
            commands.is_closed = true;
            if commands.running.is_empty() {
                return true;
            }
            for running in commands.running.values() {
                running.stop.now();
            }
            drop(commands);
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests;
