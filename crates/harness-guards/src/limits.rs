//! The limits of the owner: `$APP_HOME/config/limits.json`. Without a file the careful defaults hold: no money, three trials
//! for a case, a day between two trials of one part.
//!
//! A file that is there and cannot be trusted or read stops the work that asks. Falling back to the defaults could allow more
//! than the owner wrote.

use crate::error::{Code, GuardError, Result};
use crate::file::{Fault, Settings};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// The most of something. What is not named has no limit here.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Cap {
    pub max_tokens: Option<i64>,
    /// 0 means that nothing may cost money.
    pub max_cost_usd: Option<f64>,
}

/// How often the harness may experiment on itself (plan §10.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Trials {
    pub max_per_cluster: u32,
    pub cooldown_hours: u32,
    pub max_per_day: u32,
}

impl Default for Trials {
    fn default() -> Self {
        Self {
            max_per_cluster: 3,
            cooldown_hours: 24,
            // The plan asks for a daily limit and names no number. This one is enough for four cases.
            max_per_day: 12,
        }
    }
}

/// Every limit that is not in the contract of a run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Limits {
    /// All runs and providers of a day.
    pub day: Cap,
    /// Each provider that is not in `providers`.
    pub provider_day: Cap,
    pub providers: BTreeMap<String, Cap>,
    pub trials: Trials,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            // Open point O3 of the plan: until the owner decides, nothing may cost money.
            day: Cap {
                max_tokens: None,
                max_cost_usd: Some(0.0),
            },
            provider_day: Cap::default(),
            providers: BTreeMap::new(),
            trials: Trials::default(),
        }
    }
}

fn has_a_list(value: &Value) -> bool {
    match value {
        Value::Array(_) => true,
        Value::Object(members) => members.values().any(has_a_list),
        _ => false,
    }
}

fn is_sound(cap: &Cap) -> bool {
    cap.max_tokens.is_none_or(|tokens| tokens >= 0)
        && cap
            .max_cost_usd
            .is_none_or(|cost| cost.is_finite() && cost >= 0.0)
}

impl Limits {
    /// The limits as the file says them now.
    pub fn read(home: &Path) -> Result<Self> {
        let value = match Settings::new(home, "limits.json").read::<Value>() {
            Ok(value) => value,
            Err(Fault::Missing) => return Ok(Self::default()),
            Err(fault) => return Err(unusable(fault.as_str())),
        };
        // `serde` fills a struct from a list too, and a list says nowhere which number is which.
        if has_a_list(&value) {
            return Err(unusable(Fault::WrongShape.as_str()));
        }
        let limits: Self =
            serde_json::from_value(value).map_err(|_| unusable(Fault::WrongShape.as_str()))?;
        let is_usable = [&limits.day, &limits.provider_day]
            .into_iter()
            .chain(limits.providers.values())
            .all(is_sound);
        if is_usable {
            Ok(limits)
        } else {
            Err(unusable("a limit below zero"))
        }
    }

    /// The limits of one provider for a day.
    #[must_use]
    pub fn of_provider(&self, provider_id: &str) -> Cap {
        self.providers
            .get(provider_id)
            .copied()
            .unwrap_or(self.provider_day)
    }
}

fn unusable(why: &str) -> GuardError {
    GuardError::new(
        Code::SettingsInvalid,
        format!("config/limits.json cannot be used, so nothing is allowed: {why}"),
    )
}
