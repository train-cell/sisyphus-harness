//! Room on this machine (plan §10.6, H8, H9): memory, load, graphics processor, battery and heat. Work of a person goes first. Work in the
//! background waits while the machine has no room, and also while nobody can say whether it has.

pub mod linux;
#[cfg(target_os = "macos")]
mod macos;

use crate::error::{Code, GuardError};
use serde::Serialize;
use std::fmt;

/// Below this charge a machine without mains does no background work, and away mode ends (plan §13).
pub const LOW_BATTERY_PERCENT: u8 = 20;
/// With one waiting program for each core, every new one makes the others slower.
const BUSY_LOAD: f64 = 1.0;
/// A model that answers on this machine keeps its graphics processor above this.
const BUSY_GPU_PERCENT: u8 = 80;

/// How bad it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Normal,
    Warning,
    Critical,
}

/// Where the power comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "power")]
pub enum Battery {
    /// This machine has none.
    None,
    Mains {
        percent: Option<u8>,
    },
    Battery {
        percent: u8,
    },
    /// The system gave no answer, or one that makes no sense.
    Unknown,
}

impl Battery {
    /// True when the charge is too low, or when nobody can say that it is not.
    #[must_use]
    pub const fn is_low(self) -> bool {
        match self {
            Self::None | Self::Mains { .. } => false,
            Self::Battery { percent } => percent < LOW_BATTERY_PERCENT,
            Self::Unknown => true,
        }
    }
}

/// What the machine says at one moment. `None` means that it says nothing.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Reading {
    pub memory: Option<Level>,
    pub memory_free_percent: Option<u8>,
    pub memory_total_bytes: Option<u64>,
    /// Programs that run or wait, for each core, over the last minute.
    pub load_per_core: Option<f64>,
    /// The busiest graphics processor. Its memory is a part of `memory` on a Mac.
    pub gpu_busy_percent: Option<u8>,
    pub battery: Battery,
    pub heat: Option<Level>,
}

/// Reads this machine. A test has its own.
pub trait Sensors: Send + Sync + fmt::Debug {
    fn read(&self) -> Reading;
}

/// Why background work waits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// A person is waiting for something.
    Foreground,
    Memory,
    MemoryUnknown,
    Load,
    LoadUnknown,
    Gpu,
    Battery,
    BatteryUnknown,
    Heat,
}

impl Reason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Foreground => "foreground",
            Self::Memory => "memory",
            Self::MemoryUnknown => "memory_unknown",
            Self::Load => "load",
            Self::LoadUnknown => "load_unknown",
            Self::Gpu => "gpu",
            Self::Battery => "battery",
            Self::BatteryUnknown => "battery_unknown",
            Self::Heat => "heat",
        }
    }
}

/// Every reason for background work to wait now. `foreground` is the number of runs that a person waits for.
#[must_use]
pub fn reasons(reading: &Reading, foreground: usize) -> Vec<Reason> {
    let mut found = Vec::new();
    if foreground > 0 {
        found.push(Reason::Foreground);
    }
    match reading.memory {
        None => found.push(Reason::MemoryUnknown),
        Some(Level::Normal) => {}
        Some(Level::Warning | Level::Critical) => found.push(Reason::Memory),
    }
    match reading.load_per_core {
        Some(load) if load < BUSY_LOAD => {}
        Some(load) if load.is_finite() => found.push(Reason::Load),
        _ => found.push(Reason::LoadUnknown),
    }
    if reading
        .gpu_busy_percent
        .is_some_and(|busy| busy >= BUSY_GPU_PERCENT)
    {
        found.push(Reason::Gpu);
    }
    match reading.battery {
        Battery::Unknown => found.push(Reason::BatteryUnknown),
        battery if battery.is_low() => found.push(Reason::Battery),
        _ => {}
    }
    // Many machines say nothing about heat or their graphics processor. That alone stops nobody, and the reading shows it.
    if reading.heat.is_some_and(|heat| heat > Level::Normal) {
        found.push(Reason::Heat);
    }
    found
}

/// Asked before each piece of background work.
pub fn allow_background(reading: &Reading, foreground: usize) -> Result<(), GuardError> {
    let found = reasons(reading, foreground);
    if found.is_empty() {
        return Ok(());
    }
    let names: Vec<_> = found.into_iter().map(Reason::as_str).collect();
    Err(GuardError::new(
        Code::Paused,
        format!("background work waits: {}", names.join(", ")),
    ))
}

/// The sensors of the machine that this program runs on.
#[must_use]
pub fn of_this_machine() -> Box<dyn Sensors> {
    #[cfg(target_os = "macos")]
    return Box::new(macos::Mac);
    #[cfg(not(target_os = "macos"))]
    return Box::new(linux::Files::of_this_machine());
}

pub(crate) fn cores() -> f64 {
    let count = std::thread::available_parallelism().map_or(1, usize::from);
    // A number of cores is far below the limit of exact numbers.
    f64::from(u32::try_from(count).unwrap_or(u32::MAX))
}
