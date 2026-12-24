//! Which changes of the harness a model may propose (plan Appendix J3). The level comes from its measurements and from
//! `policy/ability.json`, each time anew. No receipt, model, plugin or project file can name a level, and everything that is missing,
//! old or damaged means level 0.

use harness_ledger::ability::{self, Measurement, ModelRef, Newest, Standing, lower_bound};
use harness_ledger::evolution::brake;
use harness_ledger::evolution::proposals::Author;
use harness_ledger::{Connection, LedgerError, Transaction};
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
    /// Every exercise of so many days before the newest measurement counts, so that nobody repeats one until it is good.
    pub counted_days: i64,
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
            && policy.counted_days >= 30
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

    /// Whether so many of so many are enough.
    pub fn is_enough(&self, attempts: u32, passed: u32) -> bool {
        i64::from(attempts) >= self.min_attempts
            && lower_bound(passed, attempts) >= self.least_bound
    }

    /// The names that did not pass.
    fn failed(&self, names: &[String], evidence: &Evidence) -> Vec<String> {
        let passed = |name: &&String| {
            let (attempts, passed) = evidence.of(name);
            self.is_enough(attempts, passed)
        };
        names.iter().filter(|name| !passed(name)).cloned().collect()
    }
}

/// What all exercises of the counted days have shown together, those of a measurement that was broken off among them.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Evidence {
    pub measurements: u32,
    /// So many of them have no result.
    pub broken_off: u32,
    pub exercises: Vec<Counted>,
}

/// One kind of exercise.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Counted {
    pub task_family: String,
    pub attempts: u32,
    pub passed: u32,
    /// What the model can do at least, as far as so few can tell.
    pub lower_bound: f64,
}

impl Evidence {
    /// Counts these measurements, the newest first, back from the day on which that one began.
    ///
    /// A clock that was wrong only makes less of a model. When a measurement lies later than the one after it, somebody has set the clock
    /// back in between, and nobody knows how old it is or any before it: only what went wrong in them counts. And when the newest one
    /// lies ahead of the clock, what went wrong counts back from now.
    #[must_use]
    pub fn counted(policy: &Policy, measurements: &[Measurement], now_ms: i64) -> Self {
        let mut all = Self::default();
        let Some(newest) = measurements.first() else {
            return all;
        };
        let days = policy.counted_days.saturating_mul(DAY_SECONDS * 1_000);
        let (mut after_ms, mut is_ordered) = (newest.began_ms, true);
        for one in measurements {
            is_ordered &= one.began_ms <= after_ms;
            after_ms = one.began_ms;
            if one.began_ms < newest.began_ms.min(now_ms).saturating_sub(days) {
                continue;
            }
            let is_sure = is_ordered && one.began_ms >= newest.began_ms.saturating_sub(days);
            all.measurements += 1;
            all.broken_off += u32::from(!one.has_result);
            for verdict in &one.verdicts {
                if is_sure || !verdict.passed {
                    all.add(&verdict.family, verdict.passed);
                }
            }
        }
        all
    }

    fn add(&mut self, name: &str, has_passed: bool) {
        let passed = u32::from(has_passed);
        let known = self
            .exercises
            .iter_mut()
            .find(|one| one.task_family == name);
        if let Some(one) = known {
            one.attempts += 1;
            one.passed += passed;
            one.lower_bound = lower_bound(one.passed, one.attempts);
        } else {
            self.exercises.push(Counted {
                task_family: name.to_owned(),
                attempts: 1,
                passed,
                lower_bound: lower_bound(passed, 1),
            });
        }
    }

    /// Attempts of this kind, and those that passed.
    #[must_use]
    pub fn of(&self, name: &str) -> (u32, u32) {
        let known = self.exercises.iter().find(|one| one.task_family == name);
        known.map_or((0, 0), |one| (one.attempts, one.passed))
    }
}

/// Why a model has its level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// The measurements count as they are.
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
            Self::Measured => "this is what its measurements of the last weeks give together",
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
#[derive(Debug, Clone, PartialEq)]
pub struct Judged {
    pub level: u8,
    pub reason: Reason,
    /// The kinds of exercises that keep it from the next level.
    pub held_by: Vec<String>,
    /// What it has shown. `None` when nothing of it counts.
    pub evidence: Option<Evidence>,
}

impl Judged {
    /// Level 0.
    #[must_use]
    pub const fn nothing(reason: Reason) -> Self {
        Self {
            level: 0,
            reason,
            held_by: Vec::new(),
            evidence: None,
        }
    }
}

/// The level of an author now, with the brake, and why. Nothing records which version of a model has answered, so the version that somebody
/// names here can only lower the level: it has to be measured itself, and every other version of the model that was measured in the last
/// weeks counts too. The lowest one decides.
pub fn level_of(
    connection: &Connection,
    author: &Author,
    now_ms: i64,
) -> harness_ledger::Result<(u8, String)> {
    let failed = brake::in_a_row(connection, Some((&author.provider_id, &author.model_id)))?;
    let judged = |one: &Author| {
        let standing = ability::standing_in(connection, &model_of(one));
        braked(standing, &failed, now_ms)
    };
    let named = judged(author)?;
    let mut lowest = (named.level, named.reason.text().to_owned());
    let days = Policy::built_in().map_or(0, |policy| policy.counted_days);
    let since_ms = now_ms.saturating_sub(days.saturating_mul(1000 * DAY_SECONDS));
    let found =
        ability::versions_since(connection, &author.provider_id, &author.model_id, since_ms);
    let versions = match found {
        Ok(versions) => versions,
        Err(LedgerError::Corrupt(_)) => return Ok((0, Reason::Damaged.text().to_owned())),
        Err(error) => return Err(error),
    };
    for (version, quantization) in versions {
        let other = Author {
            version,
            quantization,
            ..author.clone()
        };
        let found = judged(&other)?;
        // What was measured with another ruler says nothing here.
        if found.reason != Reason::OtherExercises && found.level < lowest.0 {
            let why = format!(
                "its version {} has this level, and nobody can prove which one was asked",
                other.version
            );
            lowest = (found.level, why);
        }
    }
    Ok(lowest)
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

fn model_of(author: &Author) -> ModelRef<'_> {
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
        let (level, why) = level_of(tx, author, now_ms)?;
        if level < needed {
            return Err(LedgerError::Refused {
                code: "ERR_ABILITY_LEVEL",
                rpc: -32001,
                message: format!(
                    "{} has level {level} and this change needs level {needed}: {why}",
                    author.model_id
                ),
            });
        }
        lowest = lowest.min(level);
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
    let evidence = Evidence::counted(policy, &newest.measurements, now_ms);
    let measured = measured(policy, evidence);
    match &newest.lowered {
        Some(lowered) if lowered.level < measured.level => Judged {
            level: lowered.level,
            evidence: measured.evidence,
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

fn measured(policy: &Policy, evidence: Evidence) -> Judged {
    let (small, large) = (
        policy.failed(&policy.small, &evidence),
        policy.failed(&policy.large, &evidence),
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
        evidence: Some(evidence),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_ledger::ability::Verdict;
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
            ("/counted_days", json!(29)),
            ("/counted_days", json!(null)),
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

    const DAY: i64 = 24 * 60 * 60 * 1000;

    /// A measurement of so many days ago with these numbers of passed exercises, each out of twelve.
    fn measurement(days_ago: i64, passed: &[(&str, u32)]) -> Measurement {
        let verdict = |name: &str, exercise, passed| Verdict {
            run_id: format!("{name}-{exercise}"),
            family: name.to_owned(),
            exercise,
            passed,
        };
        let verdicts = passed.iter().flat_map(|(name, passed)| {
            (0..12).map(move |exercise| verdict(name, exercise, exercise < *passed))
        });
        Measurement {
            began_ms: NOW - days_ago * DAY,
            has_result: true,
            verdicts: verdicts.collect(),
        }
    }

    fn standing(passed: &[(&str, u32)], revision: Option<&str>) -> Standing {
        let policy = Policy::built_in().unwrap();
        let receipt = json!({
            "model": {"revision": revision}, "suite": {"sha256": policy.suite.sha256},
        });
        let measured_utc = "2026-12-23T17:59:00.000Z".to_owned();
        let measurements = vec![measurement(0, passed)];
        let newest = Newest::for_test(receipt, measured_utc, measurements);
        Standing::Measured(Box::new(newest))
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

    /// The small changes in these measurements, the newest first: how many there were, and how many passed.
    fn small(measurements: &[Measurement], now_ms: i64) -> (u32, u32) {
        let policy = Policy::built_in().unwrap();
        Evidence::counted(policy, measurements, now_ms).of("small_change")
    }

    fn of_small(days_ago: i64, passed: u32) -> Measurement {
        measurement(days_ago, &[("small_change", passed)])
    }

    #[test]
    fn all_of_the_last_days_counts_together() {
        let policy = Policy::built_in().unwrap();
        assert_eq!(
            Evidence::counted(policy, &[], NOW),
            Evidence::default(),
            "nothing shows nothing"
        );
        let mut broken = of_small(3, 0);
        broken.has_result = false;
        broken.verdicts.truncate(2);
        let all = [of_small(0, 12), broken, of_small(30, 5), of_small(31, 12)];
        let seen = Evidence::counted(policy, &all, NOW);
        assert_eq!((seen.measurements, seen.broken_off), (3, 1));
        assert_eq!(seen.of("small_change"), (26, 17));
        assert!((seen.exercises[0].lower_bound - lower_bound(17, 26)).abs() < 1e-9);
        assert_eq!(seen.of("large_change"), (0, 0));
        // The days count back from the newest one, so time alone changes nothing.
        assert_eq!(small(&all, NOW + 400 * DAY), (26, 17));
    }

    #[test]
    fn a_wrong_clock_only_makes_less_of_a_model() {
        // Set back between the two: nobody knows how old the first one is, or one before it. What went wrong in them stays.
        let back = [of_small(20, 12), of_small(10, 9), of_small(25, 11)];
        assert_eq!(small(&back, NOW), (12 + 3 + 1, 12));
        // Set forward for one measurement, so that the bad ones seem to be old, and back again afterwards.
        let ahead = [of_small(-60, 12), of_small(1, 4)];
        assert_eq!(small(&ahead, NOW + 60 * DAY), (12, 12));
        assert_eq!(small(&ahead, NOW), (12 + 8, 12));
        // Set back now. The same as before counts.
        let both = [of_small(0, 12), of_small(29, 9), of_small(35, 12)];
        assert_eq!(small(&both, NOW), (24, 21));
        assert_eq!(small(&both, NOW - 10 * DAY), (24, 21));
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

        let untold = standing(&all, None);
        assert_eq!(level(&untold, NOW + 29 * DAY).0, 2);
        assert_eq!(level(&untold, NOW + 31 * DAY).1, Reason::TooOld);
        assert_eq!(
            level(&untold, NOW - DAY).1,
            Reason::TooOld,
            "nobody knows its age"
        );
        // A revision names the content, so time does not change it.
        assert_eq!(level(&good, NOW + 400 * DAY).0, 2);
    }
}
