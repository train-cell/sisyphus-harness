//! Which exercise a model gets next, and when more of them could not change the result any more (plan Appendix J2). What decides about
//! small changes comes first, and the expensive exercises come last.

use crate::ability::{Evidence, Policy};
use serde::{Deserialize, Serialize};

/// What gives no right only has to show whether the model can do it at all. What decides has as many as the rules ask for.
const TELLING_ATTEMPTS: u32 = 5;

/// A kind of exercise, with what one attempt may use. The examiner says it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Family {
    pub name: String,
    pub time_limit_s: i64,
    pub token_limit: i64,
}

/// A kind of exercise in a measurement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Step {
    pub name: String,
    pub time_limit_s: i64,
    pub token_limit: i64,
    /// How many of them there are at most.
    pub attempts: u32,
    /// The level that is decided with it, or `None` when it only says something about the model.
    pub decides: Option<u8>,
}

/// One verdict: the name of its kind, and whether it passed.
pub type Seen<'a> = (&'a str, bool);

pub fn steps(families: Vec<Family>, policy: &Policy) -> Vec<Step> {
    let needed = u32::try_from(policy.min_attempts).unwrap_or(u32::MAX);
    let mut steps: Vec<Step> = families
        .into_iter()
        .map(|family| {
            let decides = if policy.small.contains(&family.name) {
                Some(1)
            } else {
                policy.large.contains(&family.name).then_some(2)
            };
            Step {
                attempts: decides.map_or(TELLING_ATTEMPTS, |_| needed),
                name: family.name,
                time_limit_s: family.time_limit_s,
                token_limit: family.token_limit,
                decides,
            }
        })
        .collect();
    steps.sort_by_key(|step| match step.decides {
        Some(1) => 0,
        None => 1,
        Some(_) => 2,
    });
    steps
}

/// Attempts of this kind, and those that passed.
fn counted(name: &str, seen: &[Seen<'_>]) -> (u32, u32) {
    seen.iter()
        .filter(|(family, _)| *family == name)
        .fold((0, 0), |(all, passed), (_, is_good)| {
            (all + 1, passed + u32::from(*is_good))
        })
}

/// The kind and the number of the next exercise, or nothing when the measurement has all that it needs. `before` is what earlier
/// measurements have shown that count together with this one.
pub fn next<'a>(
    steps: &'a [Step],
    policy: &Policy,
    before: &Evidence,
    seen: &[Seen<'_>],
) -> Option<(&'a Step, u32)> {
    steps.iter().find_map(|step| {
        let (attempts, passed) = counted(&step.name, seen);
        let is_open = attempts < step.attempts
            && match step.decides {
                None => true,
                Some(level) => {
                    // A model with a bad measurement behind it can still show more, so this one alone has to be hopeless too.
                    let best = step.attempts - (attempts - passed);
                    let (had, good) = before.of(&step.name);
                    let is_possible = policy.is_enough(step.attempts, best)
                        || policy.is_enough(had + step.attempts, good + best);
                    is_possible && (level == 1 || has_small(policy, before, seen))
                }
            };
        is_open.then_some((step, attempts))
    })
}

/// Whether the results so far reach level 1. Without it the exercises for level 2 could give nothing.
fn has_small(policy: &Policy, before: &Evidence, seen: &[Seen<'_>]) -> bool {
    policy.small.iter().all(|name| {
        let (attempts, passed) = counted(name, seen);
        let (had, good) = before.of(name);
        policy.is_enough(had + attempts, good + passed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_ledger::ability::{Measurement, Verdict};

    fn all() -> Vec<Step> {
        let families = [
            "tool_calls",
            "large_change",
            "exact_edit",
            "small_change",
            "no_solution",
        ];
        let family = |name: &str| Family {
            name: name.into(),
            time_limit_s: 300,
            token_limit: 100_000,
        };
        steps(families.map(family).to_vec(), Policy::built_in().unwrap())
    }

    /// Goes through a measurement of a model that fails these exercises, and gives back what it got: how many of each kind.
    fn held(fails: &dyn Fn(&str, u32) -> bool) -> Vec<(String, u32)> {
        held_after(&Evidence::default(), fails)
    }

    fn held_after(before: &Evidence, fails: &dyn Fn(&str, u32) -> bool) -> Vec<(String, u32)> {
        let (steps, policy) = (all(), Policy::built_in().unwrap());
        let mut seen: Vec<Seen<'_>> = Vec::new();
        let mut got: Vec<(String, u32)> = Vec::new();
        while let Some((step, exercise)) = next(&steps, policy, before, &seen) {
            seen.push((&step.name, !fails(&step.name, exercise)));
            match got.last_mut() {
                Some((name, count)) if *name == step.name => {
                    assert_eq!(*count, exercise, "no number is left out");
                    *count += 1;
                }
                _ => {
                    assert_eq!(exercise, 0);
                    got.push((step.name.clone(), 1));
                }
            }
        }
        got
    }

    fn told(all: &[(&str, u32)]) -> Vec<(String, u32)> {
        all.iter()
            .map(|(name, count)| ((*name).to_owned(), *count))
            .collect()
    }

    #[test]
    fn what_decides_comes_first_and_the_expensive_ones_last() {
        let wanted = [
            ("small_change", 12),
            ("no_solution", 12),
            ("tool_calls", 5),
            ("exact_edit", 5),
            ("large_change", 12),
        ];
        assert_eq!(held(&|_, _| false), told(&wanted));
        // What only says something is asked to its end, whatever comes.
        let telling = held(&|name, _| name == "tool_calls" || name == "exact_edit");
        assert_eq!(telling, told(&wanted));
        // Two of twelve may go wrong.
        assert_eq!(
            held(&|name, exercise| name != "tool_calls" && exercise < 2),
            told(&wanted)
        );
    }

    #[test]
    fn a_kind_ends_as_soon_as_it_cannot_pass_and_the_large_ones_need_the_small_ones() {
        let end = [("tool_calls", 5), ("exact_edit", 5)];
        let with = |first: &[(&str, u32)]| told(&[first, &end[..]].concat());
        assert_eq!(
            held(&|_, _| true),
            with(&[("small_change", 3), ("no_solution", 3)])
        );
        assert_eq!(
            held(&|name, exercise| name == "no_solution" && exercise > 8),
            with(&[("small_change", 12), ("no_solution", 12)])
        );
        assert_eq!(
            held(&|name, exercise| name == "small_change" && [0, 4, 11].contains(&exercise)),
            with(&[("small_change", 12), ("no_solution", 12)])
        );
        let mut large = with(&[("small_change", 12), ("no_solution", 12)]);
        large.push(("large_change".into(), 4));
        assert_eq!(
            held(&|name, exercise| name == "large_change" && exercise > 0),
            large
        );
    }

    /// Earlier exercises of these kinds: how many there were, and how many passed.
    fn before(all: &[(&str, u32, u32)]) -> Evidence {
        let verdicts = all.iter().flat_map(|&(name, attempts, passed)| {
            (0..attempts).map(move |exercise| Verdict {
                run_id: format!("{name}-{exercise}"),
                family: name.to_owned(),
                exercise,
                passed: exercise < passed,
            })
        });
        let one = Measurement {
            began_ms: 0,
            has_result: true,
            verdicts: verdicts.collect(),
        };
        Evidence::counted(Policy::built_in().unwrap(), &[one], 0)
    }

    #[test]
    fn what_was_shown_before_counts_together_with_this_one() {
        let small = [("small_change", 12), ("no_solution", 12)];
        let telling = [("tool_calls", 5), ("exact_edit", 5)];
        let with_large = told(&[&small[..], &telling, &[("large_change", 12)]].concat());
        // Everything is right now, and with the bad ones of before it is not enough yet. All the same it can show all that it can.
        let bad = before(&[("small_change", 12, 4), ("no_solution", 12, 12)]);
        assert_eq!(
            held_after(&bad, &|_, _| false),
            told(&[&small[..], &telling].concat())
        );
        let better = before(&[("small_change", 24, 16), ("no_solution", 24, 24)]);
        assert_eq!(held_after(&better, &|_, _| false), with_large);
        // Three wrong ones are too many for this one alone, and not together with those of before.
        let good = before(&[("small_change", 12, 12), ("no_solution", 12, 12)]);
        assert_eq!(
            held_after(&good, &|name, exercise| name == "small_change"
                && exercise < 3),
            with_large
        );
        let nothing = [("small_change", 8), ("no_solution", 12)];
        assert_eq!(
            held_after(&good, &|name, _| name == "small_change"),
            told(&[&nothing[..], &telling].concat())
        );
    }
}
