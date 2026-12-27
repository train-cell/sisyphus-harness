//! The owner's switch for automatic promotion: `$APP_HOME/config/autopromote.json`. It starts off. Only the owner at this
//! computer turns it on, and it works only while Ring 0 is as it was sealed (plan §6.3 and Appendix B).

use crate::error::{Code, GuardError, Result};
use crate::file::{Fault, Settings};
use crate::seal;
use harness_protocol::contracts_generated::rpc_generated::PrincipalKind;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Flag {
    enabled: bool,
}

/// Who asks. The caller of this crate has to know it from the connection: nothing here can look at it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Asker {
    pub kind: PrincipalKind,
    /// The connection comes from this computer and this user, not from a device or a channel.
    pub is_local: bool,
}

/// The switch and the seal at one moment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Status {
    /// What the owner chose.
    pub switched_on: bool,
    /// Something may be promoted now: switched on, and Ring 0 is sealed.
    pub may_promote: bool,
    /// Why the seal does not hold.
    pub unsealed: Option<String>,
    /// Why the file does not count. The switch is off then.
    pub fault: Option<Fault>,
}

/// The switch of one app home.
#[derive(Debug)]
pub struct AutoPromote {
    file: Settings,
    /// The checkout whose Ring 0 judges the promotions. Without one there is nothing sealed.
    checkout: Option<PathBuf>,
}

impl AutoPromote {
    #[must_use]
    pub fn of(home: &Path, checkout: Option<PathBuf>) -> Self {
        Self {
            file: Settings::new(home, "autopromote.json"),
            checkout,
        }
    }

    /// The checkout of this program. Its Ring 0 judges, and its files are the core.
    #[must_use]
    pub fn checkout(&self) -> Option<&Path> {
        self.checkout.as_deref()
    }

    fn seal(&self) -> Result<()> {
        let checkout = self.checkout.as_ref().ok_or_else(|| {
            GuardError::new(
                Code::Ring0Unsealed,
                "this program does not belong to a sealed checkout",
            )
        })?;
        seal::check(checkout).map(|_| ())
    }

    fn flag(&self) -> (bool, Option<Fault>) {
        match self.file.read::<Flag>() {
            Ok(flag) => (flag.enabled, None),
            Err(fault) => (false, Some(fault)),
        }
    }

    /// Both answers, read again at this moment.
    #[must_use]
    pub fn status(&self) -> Status {
        let (switched_on, fault) = self.flag();
        let unsealed = self.seal().err().map(|error| error.message().to_owned());
        Status {
            switched_on,
            may_promote: switched_on && unsealed.is_none(),
            unsealed,
            fault,
        }
    }

    /// Asked before each automatic promotion.
    pub fn allows(&self) -> Result<()> {
        if !self.flag().0 {
            return Err(GuardError::new(
                Code::AutopromoteOff,
                "the owner has not switched automatic promotion on",
            ));
        }
        self.seal()
    }

    /// Turns the switch. "Off" is for everybody who works for the owner, and it needs no seal.
    pub fn set(&self, asker: Asker, on: bool) -> Result<Status> {
        if on {
            if asker.kind != PrincipalKind::Owner || !asker.is_local {
                return Err(GuardError::new(
                    Code::Denied,
                    "only the owner at this computer turns automatic promotion on",
                ));
            }
            self.seal()?;
        }
        self.file.write(&Flag { enabled: on })?;
        let status = self.status();
        if status.switched_on == on {
            Ok(status)
        } else {
            Err(GuardError::new(
                Code::SettingsInvalid,
                "the switch was written and does not read as it was written",
            ))
        }
    }
}
