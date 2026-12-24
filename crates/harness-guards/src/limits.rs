//! The limits of the owner: `$APP_HOME/config/limits.json`. Without a file the careful defaults hold: no money, three trials
//! for a case, a day between two trials of one part. What the file does not name keeps its default, member by member: whoever
//! adds a limit of tokens has not allowed any money. Only an explicit `null` lifts a limit.
//!
//! A file that is there and cannot be trusted or read stops the work that asks. Falling back to the defaults could allow more
//! than the owner wrote.

use crate::error::{Code, GuardError, Result};
use crate::file::{Fault, Settings};
use harness_ledger::clock::{day_text, utc_millis};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

/// The most of something. `None` is no limit.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize)]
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
    /// How long one trial may take. After that its change makes room for the next one.
    pub max_days: u32,
}

/// The money of a trial is held as long as it is open, so nobody may keep one open for ever.
const DAYS_OF_A_TRIAL: std::ops::RangeInclusive<u32> = 1..=60;

impl Default for Trials {
    fn default() -> Self {
        Self {
            max_per_cluster: 3,
            cooldown_hours: 24,
            // The plan asks for a daily limit and names no number. This one is enough for four cases.
            max_per_day: 12,
            // 2,178 attempts of five minutes take eight days, and a computer is not on all the time.
            max_days: 14,
        }
    }
}

/// Every limit that is not in the contract of a run.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Limits {
    /// All attempts of one turn of a run.
    pub turn: Cap,
    /// All runs and providers of a day.
    pub day: Cap,
    /// All runs and providers of a calendar month (UTC).
    pub month: Cap,
    /// Each provider that is not in `providers`.
    pub provider_day: Cap,
    pub providers: BTreeMap<String, Cap>,
    pub trials: Trials,
    /// Days (UTC) that the clock of this computer has said by mistake. No sum of a day or a month begins at one of them while it is
    /// still to come.
    pub wrong_days: Vec<String>,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            turn: Cap::default(),
            month: Cap::default(),
            // Open point O3 of the plan: until the owner decides, nothing may cost money.
            day: Cap {
                max_tokens: None,
                max_cost_usd: Some(0.0),
            },
            provider_day: Cap::default(),
            providers: BTreeMap::new(),
            trials: Trials::default(),
            wrong_days: Vec::new(),
        }
    }
}

/// A limit as the file has it. Nothing said is not the same as `null`.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct CapText {
    #[serde(deserialize_with = "said")]
    max_tokens: Option<Option<i64>>,
    #[serde(deserialize_with = "said")]
    max_cost_usd: Option<Option<f64>>,
}

fn said<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    source: D,
) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::deserialize(source).map(Some)
}

impl CapText {
    fn over(&self, base: Cap) -> Cap {
        Cap {
            max_tokens: self.max_tokens.unwrap_or(base.max_tokens),
            max_cost_usd: self.max_cost_usd.unwrap_or(base.max_cost_usd),
        }
    }
}

/// The file.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct LimitsText {
    turn: CapText,
    day: CapText,
    month: CapText,
    provider_day: CapText,
    providers: BTreeMap<String, CapText>,
    trials: Trials,
    wrong_days: Vec<String>,
}

impl From<LimitsText> for Limits {
    fn from(text: LimitsText) -> Self {
        let base = Self::default();
        let provider_day = text.provider_day.over(base.provider_day);
        Self {
            turn: text.turn.over(base.turn),
            day: text.day.over(base.day),
            month: text.month.over(base.month),
            provider_day,
            providers: text
                .providers
                .into_iter()
                .map(|(id, cap)| (id, cap.over(provider_day)))
                .collect(),
            trials: text.trials,
            wrong_days: text.wrong_days,
        }
    }
}

/// Who a limit comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SetBy {
    Default,
    Owner,
}

/// One limit as a person sees it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    /// The place in the file, as a JSON pointer.
    pub path: String,
    /// `null` is no limit.
    pub value: Value,
    pub set_by: SetBy,
}

/// `wrong_days` is the one list of the file.
fn has_a_wrong_list(file: &Value) -> bool {
    fn has_a_list(value: &Value) -> bool {
        match value {
            Value::Array(_) => true,
            Value::Object(members) => members.values().any(has_a_list),
            _ => false,
        }
    }
    file.as_object().is_none_or(|members| {
        let others = members.iter().filter(|(name, _)| *name != "wrong_days");
        others.map(|(_, value)| value).any(has_a_list)
    })
}

/// A day as the ledger writes it, for example 2099-01-01.
fn is_a_day(text: &str) -> bool {
    utc_millis(&format!("{text}T00:00:00.000Z")).is_some_and(|at| day_text(at) == text)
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
        Self::read_shown(home).map(|(limits, _)| limits)
    }

    /// The limits, and for each of them who set it.
    pub fn read_shown(home: &Path) -> Result<(Self, Vec<Shown>)> {
        let value = match Settings::new(home, "limits.json").read::<Value>() {
            Ok(value) => value,
            Err(Fault::Missing) => json!({}),
            Err(fault) => return Err(unusable(fault.as_str())),
        };
        // `serde` fills a struct from a list too, and a list says nowhere which number is which.
        if has_a_wrong_list(&value) {
            return Err(unusable(Fault::WrongShape.as_str()));
        }
        let text: LimitsText =
            LimitsText::deserialize(&value).map_err(|_| unusable(Fault::WrongShape.as_str()))?;
        let limits = Self::from(text);
        let is_usable = [
            &limits.turn,
            &limits.day,
            &limits.month,
            &limits.provider_day,
        ]
        .into_iter()
        .chain(limits.providers.values())
        .all(is_sound);
        if !is_usable {
            return Err(unusable("a limit below zero"));
        }
        if !DAYS_OF_A_TRIAL.contains(&limits.trials.max_days) {
            return Err(unusable("trials/max_days is a number from 1 to 60"));
        }
        if !limits.wrong_days.iter().all(|day| is_a_day(day)) {
            return Err(unusable("a wrong day is not written like 2099-01-01"));
        }
        let shown = limits.shown(&value);
        Ok((limits, shown))
    }

    /// Every limit beside the file that was read.
    fn shown(&self, file: &Value) -> Vec<Shown> {
        let by = |is_written: bool| {
            if is_written {
                SetBy::Owner
            } else {
                SetBy::Default
            }
        };
        let one = |path: String, value: Value| Shown {
            set_by: by(file.pointer(&path).is_some()),
            path,
            value,
        };
        let caps = |place: &str, cap: &Cap| {
            [
                one(format!("{place}/max_tokens"), json!(cap.max_tokens)),
                one(format!("{place}/max_cost_usd"), json!(cap.max_cost_usd)),
            ]
        };
        let mut shown: Vec<Shown> = [
            caps("/turn", &self.turn),
            caps("/day", &self.day),
            caps("/month", &self.month),
        ]
        .concat();
        let of_all = caps("/provider_day", &self.provider_day);
        for (id, cap) in &self.providers {
            let id = id.replace('~', "~0").replace('/', "~1");
            let own = caps(&format!("/providers/{id}"), cap);
            shown.extend(own.into_iter().zip(&of_all).map(|(own, of_all)| {
                // What this provider does not name was said, or not said, for all of them.
                if own.set_by == SetBy::Default {
                    Shown {
                        set_by: of_all.set_by,
                        ..own
                    }
                } else {
                    own
                }
            }));
        }
        shown.extend(of_all);
        let trials = &self.trials;
        for (name, value) in [
            ("max_per_cluster", trials.max_per_cluster),
            ("cooldown_hours", trials.cooldown_hours),
            ("max_per_day", trials.max_per_day),
            ("max_days", trials.max_days),
        ] {
            shown.push(one(format!("/trials/{name}"), json!(value)));
        }
        if !self.wrong_days.is_empty() {
            shown.push(one("/wrong_days".to_owned(), json!(self.wrong_days)));
        }
        shown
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
