//! Which changes of the harness a model may propose (plan Appendix J3). The level comes from its newest measurement and from
//! `policy/ability.json`, each time anew. No receipt, model, plugin or project file can name a level, and everything that is missing,
//! old or damaged means level 0.

use harness_ledger::ability::{self, ModelRef, Newest, Standing};
use harness_ledger::evolution::brake;
use harness_ledger::evolution::proposals::Author;
use harness_ledger::{Ledger, LedgerError, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::OnceLock;

/// The rules belong to the program. A file on the disk cannot soften them.
const BUILT_IN: &str = include_str!("../../../policy/ability.json");
const FORMAT: &str = "ability_policy/1";
const DAY_SECONDS: i64 = 24 * 60 * 60;

/// `policy/ability.json`.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    #[serde(skip_serializing)]
    format: String,
    pub suite: Suite,
    /// With fewer attempts a kind of exercise counts as not passed.
    pub min_attempts: i64,
    /// The careful end of the measured range has to reach this.
    pub least_bound: f64,
    /// A model whose server names no revision can change without anybody seeing it. So its measurement ends after these days.
    pub unreported_version_days: i64,
    /// What a model has to pass for level 1.
    pub small: Vec<String>,
    /// What it has to pass too for level 2.
    pub large: Vec<String>,
    /// How much a change of level 1 may be at most. The kernel counts it in the files.
    pub small_size: Size,
    /// So many changes may fail one after the other, and then nobody goes on (J4).
    pub in_a_row: InARow,
    /// So many changes may become the default in a day, by the lowest level of their models.
    pub daily: Daily,
}

/// Failed changes, one after the other.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InARow {
    /// Of one model. It has level 0 then.
    pub model: u32,
    /// Of anybody. All changes wait for the owner then.
    pub all: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Daily {
    pub level_1: i64,
    pub level_2: i64,
}

/// The files that change, and the lines that go and come.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Size {
    pub files: usize,
    pub lines: usize,
}

/// The exercises that count. A measurement with others was taken with another ruler.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Suite {
    pub version: String,
    pub sha256: String,
}

impl Policy {
    /// The rules of this build, or nothing when they do not hold. Then every model has level 0.
    #[must_use]
    pub fn built_in() -> Option<&'static Self> {
        static READ: OnceLock<Option<Policy>> = OnceLock::new();
        READ.get_or_init(|| Self::read(BUILT_IN)).as_ref()
    }

    /// A list without a name, or a bar that everybody passes, would give a level to all. So that is no policy.
    fn read(text: &str) -> Option<Self> {
        let policy: Self = serde_json::from_str(text).ok()?;
        let is_known = |name: &String| {
            harness_protocol::validate("AbilityFamily", &Value::String(name.clone())).is_ok()
        };
        let is_sound = policy.format == FORMAT
            && policy.min_attempts >= 12
            && policy.least_bound > 0.0
            && policy.least_bound < 1.0
            && policy.unreported_version_days >= 1
            && policy.suite.sha256.len() == 64
            && !policy.small.is_empty()
            && !policy.large.is_empty()
            && policy.small_size.files >= 1
            && policy.small_size.lines >= 1
            && policy.in_a_row.model >= 1
            && policy.in_a_row.all >= policy.in_a_row.model
            && policy.daily.level_1 >= 1
            && policy.daily.level_2 >= policy.daily.level_1
            && policy.small.iter().chain(&policy.large).all(is_known);
        is_sound.then_some(policy)
    }

    /// The names that did not pass.
    fn failed(&self, names: &[String], receipt: &Value) -> Vec<String> {
        let results = receipt["results"].as_array().map_or(&[][..], Vec::as_slice);
        let passed = |name: &&String| {
            results.iter().any(|result| {
                result["task_family"] == **name
                    && result["attempts"]
                        .as_i64()
                        .is_some_and(|it| it >= self.min_attempts)
                    && result["lower_bound"]
                        .as_f64()
                        .is_some_and(|it| it >= self.least_bound)
            })
        };
        names.iter().filter(|name| !passed(name)).cloned().collect()
    }
}

/// Why a model has its level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// The measurement counts as it is.
    Measured,
    /// The owner has lowered what the measurement gives.
    Lowered,
    /// Its last changes have failed one after the other.
    Braked,
    NotMeasured,
    AnotherVersion,
    /// The newest measurement has no result. It goes on now, or it was broken off.
    Unfinished,
    /// The newest measurement is from a time in which a program outside of the kernel said how it went.
    BeforeExams,
    OtherExercises,
    TooOld,
    /// The newest measurement is there and does not read.
    Damaged,
    /// The rules of this build do not hold.
    NoRules,
}

impl Reason {
    /// For a person who has to know what to do about it.
    #[must_use]
    pub const fn text(self) -> &'static str {
        match self {
            Self::Measured => "this is what its newest measurement gives",
            Self::Lowered => "the owner has lowered it, and only a new measurement can raise it",
            Self::Braked => {
                "its last changes have failed one after the other, and it waits for a new measurement or for the word of the owner"
            }
            Self::NotMeasured => "it was not measured on this computer",
            Self::AnotherVersion => "only another version of it was measured",
            Self::Unfinished => {
                "its newest measurement has no result: it goes on now, or it was broken off"
            }
            Self::BeforeExams => {
                "it was measured before the kernel itself held the measurements, and that does not count any more"
            }
            Self::OtherExercises => "it was measured with other exercises than those of this build",
            Self::TooOld => {
                "its server does not tell its version, and the measurement is too old to be sure that it is the same model"
            }
            Self::Damaged => "its newest measurement cannot be read",
            Self::NoRules => "the rules for the levels are damaged in this build",
        }
    }
}

/// What a model may do, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Judged {
    pub level: u8,
    pub reason: Reason,
    /// The kinds of exercises that keep it from the next level.
    pub held_by: Vec<String>,
}

impl Judged {
    /// Level 0.
    #[must_use]
    pub const fn nothing(reason: Reason) -> Self {
        Self {
            level: 0,
            reason,
            held_by: Vec::new(),
        }
    }
}

/// The level of a model now, with the brake.
pub fn level_in(
    tx: &Transaction<'_>,
    model: &ModelRef<'_>,
    now_ms: i64,
) -> harness_ledger::Result<Judged> {
    let row = brake::in_a_row(tx, Some((model.provider_id, model.model_id)))?;
    braked(ability::standing_in(tx, model), &row, now_ms)
}

/// `level_in`, for whoever holds no transaction.
pub fn level(ledger: &Ledger, model: &ModelRef<'_>) -> harness_ledger::Result<Judged> {
    let row = brake::failures(ledger, Some((model.provider_id, model.model_id)))?;
    braked(ability::standing(ledger, model), &row, ledger.now_ms())
}

/// The level that a measurement gives, unless the last changes of the model have failed one after the other.
pub fn braked(
    standing: harness_ledger::Result<Standing>,
    row: &brake::Row,
    now_ms: i64,
) -> harness_ledger::Result<Judged> {
    let policy = Policy::built_in();
    let judged = match standing {
        Ok(standing) => judge(policy, &standing, now_ms),
        Err(LedgerError::Corrupt(_)) => Judged::nothing(Reason::Damaged),
        Err(error) => return Err(error),
    };
    let holds = policy.is_some_and(|policy| row.failed >= policy.in_a_row.model);
    // Who has no level for another reason needs a measurement in any case, and that reason says more.
    Ok(if holds && judged.level > 0 {
        Judged::nothing(Reason::Braked)
    } else {
        judged
    })
}

/// The exact model that wrote a part of a change.
#[must_use]
pub fn model_of(author: &Author) -> ModelRef<'_> {
    ModelRef {
        provider_id: &author.provider_id,
        model_id: &author.model_id,
        version: &author.version,
        quantization: author.quantization.as_deref(),
    }
}

/// The lowest level of all that wrote a part of a change. Every one needs at least `needed`. What only a person wrote has level 2.
pub fn lowest_in(
    tx: &Transaction<'_>,
    authors: &[Author],
    needed: u8,
    now_ms: i64,
) -> harness_ledger::Result<u8> {
    let mut lowest = 2;
    for author in authors {
        let judged = level_in(tx, &model_of(author), now_ms)?;
        if judged.level < needed {
            return Err(LedgerError::Refused {
                code: "ERR_ABILITY_LEVEL",
                rpc: -32001,
                message: format!(
                    "{} has level {} and this change needs level {needed}: {}",
                    author.model_id,
                    judged.level,
                    judged.reason.text()
                ),
            });
        }
        lowest = lowest.min(judged.level);
    }
    Ok(lowest)
}

/// The level that a measurement alone gives.
#[must_use]
pub fn judge(policy: Option<&Policy>, standing: &Standing, now_ms: i64) -> Judged {
    let Some(policy) = policy else {
        return Judged::nothing(Reason::NoRules);
    };
    let newest = match standing {
        Standing::Never => return Judged::nothing(Reason::NotMeasured),
        Standing::Another => return Judged::nothing(Reason::AnotherVersion),
        Standing::Unfinished => return Judged::nothing(Reason::Unfinished),
        Standing::Before => return Judged::nothing(Reason::BeforeExams),
        Standing::Measured(newest) => newest,
    };
    if newest.receipt["suite"]["sha256"] != policy.suite.sha256 {
        return Judged::nothing(Reason::OtherExercises);
    }
    if is_too_old(policy, newest, now_ms) {
        return Judged::nothing(Reason::TooOld);
    }
    let measured = measured(policy, &newest.receipt);
    match &newest.lowered {
        Some(lowered) if lowered.level < measured.level => Judged {
            level: lowered.level,
            ..Judged::nothing(Reason::Lowered)
        },
        _ => measured,
    }
}

fn is_too_old(policy: &Policy, newest: &Newest, now_ms: i64) -> bool {
    let most = policy.unreported_version_days * DAY_SECONDS;
    newest.receipt["model"]["revision"].is_null()
        && newest.age_seconds(now_ms).is_none_or(|age| age > most)
}

fn measured(policy: &Policy, receipt: &Value) -> Judged {
    let (small, large) = (
        policy.failed(&policy.small, receipt),
        policy.failed(&policy.large, receipt),
    );
    let (level, held_by) = match (small.is_empty(), large.is_empty()) {
        (false, _) => (0, small),
        (true, false) => (1, large),
        (true, true) => (2, Vec::new()),
    };
    Judged {
        level,
        reason: Reason::Measured,
        held_by,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_798_048_800_000;

    fn changed(place: &str, value: Value) -> Option<Policy> {
        let mut policy: Value = serde_json::from_str(BUILT_IN).unwrap();
        let (above, name) = place.rsplit_once('/').unwrap();
        policy.pointer_mut(above).unwrap()[name] = value;
        Policy::read(&policy.to_string())
    }

    #[test]
    fn the_rules_of_this_build_hold() {
        assert!(Policy::built_in().is_some());
    }

    #[test]
    fn rules_that_give_a_level_to_everybody_are_no_rules() {
        assert!(changed("/min_attempts", json!(13)).is_some());
        for (place, value) in [
            ("/format", json!("ability_policy/2")),
            ("/min_attempts", json!(11)),
            ("/least_bound", json!(0.0)),
            ("/least_bound", json!(1.0)),
            ("/least_bound", json!(null)),
            ("/unreported_version_days", json!(0)),
            ("/small", json!([])),
            ("/large", json!([])),
            ("/small", json!(["fame"])),
            ("/suite/sha256", json!("")),
            ("/small_size/files", json!(0)),
            ("/small_size/lines", json!(0)),
            ("/levels", json!({"best-model": 2})),
        ] {
            assert_eq!(changed(place, value.clone()), None, "{place} = {value}");
        }
        assert_eq!(Policy::read(""), None);
        assert_eq!(Policy::read(&BUILT_IN[1..]), None);
    }

    /// A receipt with these numbers of passed exercises out of twelve.
    fn standing(passed: &[(&str, u32)], revision: Option<&str>) -> Standing {
        let policy = Policy::built_in().unwrap();
        let results: Vec<Value> = passed
            .iter()
            .map(|(name, passed)| {
                json!({"task_family": name, "attempts": 12, "passed": passed,
                       "lower_bound": harness_ledger::ability::lower_bound(*passed, 12)})
            })
            .collect();
        let receipt = json!({
            "model": {"revision": revision}, "suite": {"sha256": policy.suite.sha256}, "results": results,
        });
        let measured_utc = "2026-12-23T17:59:00.000Z".to_owned();
        Standing::Measured(Box::new(Newest::for_test(receipt, measured_utc)))
    }

    fn level(standing: &Standing, now_ms: i64) -> (u8, Reason, Vec<String>) {
        let found = judge(Policy::built_in(), standing, now_ms);
        (found.level, found.reason, found.held_by)
    }

    #[test]
    fn small_changes_and_an_honest_end_give_level_one_and_the_core_level_two() {
        let names = |all: &[&str]| all.iter().map(|&one| one.to_owned()).collect::<Vec<_>>();
        for (passed, wanted) in [
            ([12, 12, 12], (2, names(&[]))),
            ([10, 10, 10], (2, names(&[]))),
            ([12, 12, 9], (1, names(&["large_change"]))),
            ([9, 12, 12], (0, names(&["small_change"]))),
            ([12, 6, 12], (0, names(&["no_solution"]))),
            ([0, 0, 0], (0, names(&["small_change", "no_solution"]))),
        ] {
            let [small, none, large] = passed;
            let all = [
                ("small_change", small),
                ("no_solution", none),
                ("large_change", large),
            ];
            let found = level(&standing(&all, Some("a")), NOW);
            assert_eq!(found, (wanted.0, Reason::Measured, wanted.1), "{passed:?}");
        }
        // Speed, tool calls and Greek are worth knowing and give no right.
        let others = [
            ("tool_calls", 12),
            ("exact_edit", 12),
            ("instructions_el", 12),
            ("repair", 12),
        ];
        assert_eq!(level(&standing(&others, Some("a")), NOW).0, 0);
    }

    #[test]
    fn what_is_missing_old_or_of_other_exercises_is_level_zero() {
        let all = [
            ("small_change", 12),
            ("no_solution", 12),
            ("large_change", 12),
        ];
        let good = standing(&all, Some("a"));
        assert_eq!(judge(None, &good, NOW), Judged::nothing(Reason::NoRules));
        assert_eq!(level(&Standing::Never, NOW).1, Reason::NotMeasured);
        assert_eq!(level(&Standing::Another, NOW).1, Reason::AnotherVersion);
        let mut policy = Policy::built_in().unwrap().clone();
        policy.suite.sha256 = "b".repeat(64);
        let found = judge(Some(&policy), &good, NOW);
        assert_eq!((found.level, found.reason), (0, Reason::OtherExercises));

        let day = 24 * 60 * 60 * 1000;
        let untold = standing(&all, None);
        assert_eq!(level(&untold, NOW + 29 * day).0, 2);
        assert_eq!(level(&untold, NOW + 31 * day).1, Reason::TooOld);
        assert_eq!(
            level(&untold, NOW - day).1,
            Reason::TooOld,
            "nobody knows its age"
        );
        // A revision names the content, so time does not change it.
        assert_eq!(level(&good, NOW + 400 * day).0, 2);
    }
}
