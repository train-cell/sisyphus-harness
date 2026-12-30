//! How often a better count would have helped (plan §4: a feature proves its worth). It counts what has happened and decides nothing.

use super::Pair;
use std::cmp::Reverse;

const DAY_MS: i64 = 86_400_000;
/// Only what happened in so many days counts.
pub const WORTH_DAYS: i64 = 30;
/// A guess that is wrong by more than this part of the real number is a wrong one.
const WRONG: f64 = 0.10;
/// Near the end of the window a wrong guess costs something. Before that nobody notices it.
const NEAR: f64 = 0.80;
/// A conversation that was shortened while less than this part of the window was in use was shortened because a person asked for it.
const FULL: f64 = 0.5;

/// A conversation that was shortened, with what was believed about the request before.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shortened {
    pub at_ms: i64,
    /// Its tokens, by the plain bound.
    pub believed: u64,
    /// What was kept free for the answer.
    pub reserve: u64,
}

/// How often in the last 30 days the plain guess was in the way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Worth {
    /// A guess was wrong by more than 10 % in a request that filled more than 80 % of its window.
    pub near_full: u64,
    /// The provider refused a request as too long.
    pub refused: u64,
    /// A conversation was shortened although more than 10 % less was in use than the guess said.
    pub too_early: u64,
}

impl Worth {
    #[must_use]
    pub const fn times(self) -> u64 {
        self.near_full + self.refused + self.too_early
    }
}

fn is_wrong(said: f64, real: f64) -> bool {
    (said - real).abs() > real * WRONG
}

#[must_use]
pub fn worth(pairs: &[Pair], shortened: &[Shortened], now_ms: i64) -> Worth {
    let since = now_ms.saturating_sub(WORTH_DAYS * DAY_MS);
    let lately: Vec<&Pair> = pairs.iter().filter(|pair| pair.at_ms >= since).collect();
    let is_near_and_wrong = |pair: &&&Pair| {
        let (Some(row), Some(window)) = (pair.row(), pair.window) else {
            return false;
        };
        row.real > window as f64 * NEAR && is_wrong(row.plain(), row.real)
    };
    Worth {
        near_full: lately.iter().filter(is_near_and_wrong).count() as u64,
        refused: lately.iter().filter(|pair| pair.reported.is_none()).count() as u64,
        too_early: too_early(pairs, &lately, shortened, since),
    }
}

/// How large a conversation really was when it was shortened, nobody has counted. The requests of the same model say how much of the bound
/// is real, and the one nearest in time says how large the window was: a person can have changed it since.
fn too_early(pairs: &[Pair], lately: &[&Pair], shortened: &[Shortened], since: i64) -> u64 {
    let mut real_parts: Vec<f64> = lately
        .iter()
        .filter(|pair| pair.bound > 0)
        .filter_map(|pair| Some(pair.row()?.real / pair.bound as f64))
        .collect();
    real_parts.sort_by(f64::total_cmp);
    let Some(real_part) = real_parts.get(real_parts.len() / 2).copied() else {
        return 0;
    };
    // Of two that are as near the later one counts, because a conversation is shortened for the request behind it.
    let window_at = |at_ms: i64| {
        let known = pairs.iter().filter(|pair| pair.window.is_some());
        let nearest = known.max_by_key(|pair| {
            let distance = pair.at_ms.abs_diff(at_ms);
            (Reverse(distance), pair.at_ms, pair.window)
        });
        nearest.and_then(|pair| pair.window)
    };
    let was_too_early = |one: &&Shortened| {
        let reserve = one.reserve as f64;
        let believed = one.believed as f64 + reserve;
        let real = one.believed as f64 * real_part + reserve;
        let was_full = window_at(one.at_ms).is_none_or(|window| believed >= window as f64 * FULL);
        one.at_ms >= since && was_full && real < believed * (1.0 - WRONG)
    };
    shortened.iter().filter(was_too_early).count() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 100 * DAY_MS;

    /// The plain guess of this request is `guess`, and its bound is twice that.
    fn pair(guess: u64, reported: Option<u64>) -> Pair {
        Pair {
            at_ms: NOW - DAY_MS,
            guesses: [guess, 0, 0, 0, 0],
            bound: guess * 2,
            reported,
            window: Some(10_000),
        }
    }

    fn of(pairs: &[Pair], shortened: &[Shortened]) -> Worth {
        worth(pairs, shortened, NOW)
    }

    #[test]
    fn a_wrong_guess_counts_only_near_the_end_of_the_window() {
        let near = |guess, real| of(&[pair(guess, Some(real))], &[]).near_full;
        assert_eq!(near(10_000, 9_000), 1, "too much by 11 %");
        assert_eq!(near(8_000, 9_000), 1, "too little by 11 %");
        assert_eq!(near(9_800, 9_000), 0, "too much by 9 %");
        assert_eq!(near(16_000, 8_000), 0, "at 80 %, not above");
        assert_eq!(near(16_000, 8_001), 1);
        let nobody_knows = Pair {
            window: None,
            ..pair(10_000, Some(9_000))
        };
        assert_eq!(of(&[nobody_knows], &[]).times(), 0);
    }

    #[test]
    fn a_refusal_counts_and_what_is_older_than_30_days_does_not() {
        let refused = pair(9_000, None);
        let old = Pair {
            at_ms: NOW - WORTH_DAYS * DAY_MS - 1,
            ..refused
        };
        assert_eq!(
            of(&[refused, old], &[]),
            Worth {
                refused: 1,
                ..Worth::default()
            }
        );
        let wrong = Pair {
            at_ms: old.at_ms,
            ..pair(10_000, Some(9_000))
        };
        assert_eq!(of(&[wrong], &[]).times(), 0);
    }

    #[test]
    fn a_conversation_was_shortened_too_early_when_less_than_nine_tenths_were_there() {
        let full = Shortened {
            at_ms: NOW - 5,
            believed: 7_000,
            reserve: 1_000,
        };
        let with = |real_part: u64, one: Shortened| {
            // The bound is 2000 and this many hundredths of it are real.
            of(&[pair(1_000, Some(20 * real_part))], &[one]).too_early
        };
        // 0.89 · 7000 + 1000 = 7230 of 8000, and 0.88 · 7000 + 1000 = 7160: nine tenths are 7200.
        assert_eq!((with(89, full), with(88, full)), (0, 1));
        assert_eq!(
            with(
                50,
                Shortened {
                    believed: 3_000,
                    ..full
                }
            ),
            0,
            "a person asked for it"
        );
        assert_eq!(with(50, Shortened { at_ms: 0, ..full }), 0, "long ago");
        assert_eq!(of(&[], &[full]).times(), 0, "nobody has counted anything");
    }

    #[test]
    fn whether_a_conversation_was_full_says_the_window_of_that_day() {
        let (small, large) = (Some(10_000), Some(100_000));
        // Half of the bound is real.
        let at = |days: i64, window| Pair {
            at_ms: NOW - days * DAY_MS,
            window,
            ..pair(1_000, Some(1_000))
        };
        let too_early = |mut pairs: Vec<Pair>, days: &[i64]| {
            let one = |days: &i64| Shortened {
                at_ms: NOW - days * DAY_MS,
                believed: 7_000,
                reserve: 1_000,
            };
            let shortened: Vec<Shortened> = days.iter().map(one).collect();
            let found = of(&pairs, &shortened).too_early;
            pairs.reverse();
            assert_eq!(of(&pairs, &shortened).too_early, found, "in any order");
            found
        };
        // Ten days ago a person gave the model another window.
        let changed = |before, after| {
            let pairs = vec![at(12, before), at(8, after), at(1, after)];
            too_early(pairs, &[20, 13, 11, 9, 2])
        };
        assert_eq!(changed(small, small), 5);
        assert_eq!(changed(large, large), 0, "a person asked for them");
        assert_eq!(changed(small, large), 3);
        assert_eq!(changed(large, small), 2);
        assert_eq!(changed(None, None), 5, "nobody knows a window");
        let nobody_knew = vec![at(20, large), at(5, None)];
        assert_eq!(too_early(nobody_knew, &[5]), 0, "the nearest that says one");
        let long_ago = vec![at(31, small), at(1, large)];
        assert_eq!(
            too_early(long_ago, &[29]),
            1,
            "a request of before counts too"
        );
        // It was shortened for the request behind it.
        assert_eq!(too_early(vec![at(6, large), at(4, small)], &[5]), 1);
        assert_eq!(too_early(vec![at(6, small), at(4, large)], &[5]), 0);
        // Two runs at once, with two windows.
        assert_eq!(too_early(vec![at(4, small), at(4, large)], &[5]), 0);
    }

    #[test]
    fn numbers_that_nobody_can_mean_are_no_reason_to_break() {
        let huge = Pair {
            guesses: [u64::MAX; 5],
            bound: u64::MAX,
            reported: Some(u64::MAX),
            window: Some(1),
            at_ms: i64::MAX,
        };
        let shortened = Shortened {
            at_ms: i64::MAX,
            believed: u64::MAX,
            reserve: u64::MAX,
        };
        for now in [i64::MIN, 0, i64::MAX] {
            let found = worth(
                &[huge, pair(0, Some(0)), pair(0, Some(5))],
                &[shortened],
                now,
            );
            assert!(found.times() <= 4, "{found:?}");
        }
    }
}
