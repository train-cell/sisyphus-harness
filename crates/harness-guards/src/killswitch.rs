//! The kill switch: `$APP_HOME/config/killswitch.json`. Two switches of their own, one for changes of existing parts and one
//! for new parts. Both are off until a whole, private file says `true` (plan Appendix B).
//!
//! The file is read again at each question, so a person can stop everything with an editor or by deleting it. Going back to an
//! older version makes the harness older, so it does not ask here. The harness asks before it puts a part away by itself, and
//! its owner does not have to.

use crate::error::{Code, GuardError, Result};
use crate::file::{Fault, Settings};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, PoisonError};

/// What a switch is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    /// A change of a part that is there.
    Evolution,
    /// A new part.
    Growth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Flags {
    evolution_enabled: bool,
    growth_enabled: bool,
}

const OFF: Flags = Flags {
    evolution_enabled: false,
    growth_enabled: false,
};

/// Both switches at one moment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Status {
    pub evolution_enabled: bool,
    pub growth_enabled: bool,
    /// Why the file does not count. Both switches are off then.
    pub fault: Option<Fault>,
}

/// A change of one or both switches. What is not named stays as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    #[serde(default)]
    pub evolution_enabled: Option<bool>,
    #[serde(default)]
    pub growth_enabled: Option<bool>,
}

impl Change {
    /// True when this change allows more than before.
    #[must_use]
    pub fn turns_on(&self) -> bool {
        self.evolution_enabled == Some(true) || self.growth_enabled == Some(true)
    }
}

/// The switch of one app home.
#[derive(Debug)]
pub struct KillSwitch {
    file: Settings,
    /// One change at a time, so that none of two takes back what the other one did. The kernel is the only program that
    /// writes here, and there is one kernel for each home.
    writing: Mutex<()>,
}

impl KillSwitch {
    #[must_use]
    pub fn of(home: &Path) -> Self {
        Self {
            file: Settings::new(home, "killswitch.json"),
            writing: Mutex::new(()),
        }
    }

    fn flags(&self) -> (Flags, Option<Fault>) {
        match self.file.read::<Flags>() {
            Ok(flags) => (flags, None),
            Err(fault) => (OFF, Some(fault)),
        }
    }

    /// What the file says now.
    #[must_use]
    pub fn status(&self) -> Status {
        let (flags, fault) = self.flags();
        Status {
            evolution_enabled: flags.evolution_enabled,
            growth_enabled: flags.growth_enabled,
            fault,
        }
    }

    /// Asked before each piece of work that changes or adds a part.
    pub fn allows(&self, part: Part) -> Result<()> {
        let status = self.status();
        let (is_on, code, name) = match part {
            Part::Evolution => (status.evolution_enabled, Code::EvolutionOff, "evolution"),
            Part::Growth => (status.growth_enabled, Code::GrowthOff, "growth"),
        };
        if is_on {
            return Ok(());
        }
        let why = status.fault.map_or("it is switched off", Fault::as_str);
        Err(GuardError::new(
            code,
            format!("the kill switch stops {name}: {why}"),
        ))
    }

    /// Changes the switches and says how they are now. The caller has checked who asks.
    pub fn set(&self, change: &Change) -> Result<Status> {
        if *change == Change::default() {
            return Err(GuardError::new(
                Code::InvalidInput,
                "name the switch that changes",
            ));
        }
        let _one_at_a_time = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let (now, _) = self.flags();
        let wanted = Flags {
            evolution_enabled: change.evolution_enabled.unwrap_or(now.evolution_enabled),
            growth_enabled: change.growth_enabled.unwrap_or(now.growth_enabled),
        };
        let written = self.file.write(&wanted);
        // The answer is what the next question will read, not what was meant. "Off" is reached also when nothing could be
        // written and the file does not count.
        let status = self.status();
        let holds = status.evolution_enabled == wanted.evolution_enabled
            && status.growth_enabled == wanted.growth_enabled;
        if holds {
            return Ok(status);
        }
        written?;
        Err(GuardError::new(
            Code::SettingsInvalid,
            "the switch was written and does not read as it was written",
        ))
    }
}
