//! The factor for each kind of text: least squares with limits, in which a row that is far away from all others weighs little and at last
//! nothing. A row is measured by its plain guess and never by the number of the provider, so that no lie can give itself weight.

/// A factor is never outside of this. Beyond it the number of the provider is no count of the same text.
pub const LOWEST: f64 = 0.25;
pub const HIGHEST: f64 = 4.0;

/// Rows of this distance from the others lose weight, in widths of the usual error.
const FAR: f64 = 1.5;
/// And at this distance they have none.
const WILD: f64 = 6.0;
/// The usual error is never taken for smaller than this, or rows that fit perfectly would throw out all others.
const FINEST: f64 = 0.004;
/// Kinds that always come together in the same amount cannot be told apart. This little weight draws them to the common factor.
const PULL: f64 = 1e-3;
const ROUNDS: usize = 24;
/// In the last rounds the wild rows have no weight. Before that every row has some, so that a rare kind is not taken for a mistake.
const LAST_ROUNDS: usize = 6;

#[derive(Debug, Clone, Copy)]
pub struct Row {
    pub guesses: [f64; 5],
    pub real: f64,
}

impl Row {
    pub fn plain(&self) -> f64 {
        self.guesses.iter().sum()
    }

    pub fn by(&self, factors: &[f64; 5]) -> f64 {
        self.guesses
            .iter()
            .zip(factors)
            .map(|(guess, factor)| guess * factor)
            .sum()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fit {
    pub factors: [f64; 5],
    /// The rows that had weight at the end, in the order of the rows.
    pub is_kept: Vec<bool>,
}

fn middle(mut numbers: Vec<f64>) -> f64 {
    numbers.sort_by(f64::total_cmp);
    numbers.get(numbers.len() / 2).copied().unwrap_or(0.0)
}

/// `is_rare`: the kinds that keep the plain guess. The rows have to have a plain guess above zero.
pub fn fit(rows: &[Row], is_rare: &[bool; 5]) -> Fit {
    let common = middle(rows.iter().map(|row| row.real / row.plain()).collect());
    let common = common.clamp(LOWEST, HIGHEST);
    let mut factors = is_rare.map(|rare| if rare { 1.0 } else { common });
    let mut weights = vec![1.0; rows.len()];
    for round in 0..ROUNDS {
        let errors: Vec<f64> = rows
            .iter()
            .map(|row| (row.by(&factors) - row.real).abs() / row.plain())
            .collect();
        // The middle error times this is the width of a bell curve.
        let width = (1.4826 * middle(errors.clone())).max(FINEST);
        let is_last = round + LAST_ROUNDS >= ROUNDS;
        for (weight, error) in weights.iter_mut().zip(errors) {
            let far = error / width;
            *weight = if is_last {
                let left = 1.0 - (far / WILD).powi(2);
                if left > 0.0 { left * left } else { 0.0 }
            } else {
                (FAR / far).min(1.0)
            };
        }
        factors = solve(rows, &weights, is_rare, common, factors);
    }
    Fit {
        factors,
        is_kept: weights.into_iter().map(|weight| weight > 0.0).collect(),
    }
}

/// The least squares for these weights. One factor after the other goes to its best place inside of the limits. With the pull there is only
/// one such point for all of them, so the way there does not matter.
fn solve(
    rows: &[Row],
    weights: &[f64],
    is_rare: &[bool; 5],
    common: f64,
    from: [f64; 5],
) -> [f64; 5] {
    let mut squares = [[0.0; 5]; 5];
    let mut wanted = [0.0; 5];
    for (row, weight) in rows.iter().zip(weights) {
        let plain = row.plain();
        let share = row.guesses.map(|guess| guess / plain);
        for kind in 0..5 {
            wanted[kind] += weight * share[kind] * (row.real / plain);
            for other in 0..5 {
                squares[kind][other] += weight * share[kind] * share[other];
            }
        }
    }
    let pull = PULL * (0..5).map(|kind| squares[kind][kind]).sum::<f64>() / 5.0;
    let mut factors = from;
    for _ in 0..2000 {
        let mut moved = 0.0_f64;
        for kind in (0..5).filter(|kind| !is_rare[*kind]) {
            let of_others: f64 = (0..5)
                .filter(|other| *other != kind)
                .map(|other| squares[kind][other] * factors[other])
                .sum();
            let below = squares[kind][kind] + pull;
            if below <= 0.0 {
                continue;
            }
            let best = (wanted[kind] + pull * common - of_others) / below;
            let best = best.clamp(LOWEST, HIGHEST);
            moved = moved.max((best - factors[kind]).abs());
            factors[kind] = best;
        }
        if moved < 1e-7 {
            break;
        }
    }
    factors
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(real: impl Fn(&[f64; 5]) -> f64) -> Vec<Row> {
        (1..=60_u32)
            .map(|at| {
                let some = |step: u32, limit: u32| f64::from(at * step % limit) * 10.0 + 5.0;
                let guesses = [some(7, 11), some(5, 13), some(3, 17), some(11, 19), 300.0];
                Row {
                    guesses,
                    real: real(&guesses),
                }
            })
            .collect()
    }

    #[test]
    fn it_finds_the_factors_that_made_the_numbers() {
        let truth = [0.5, 0.9, 1.4, 2.0, 0.8];
        let found = fit(
            &rows(|guesses| guesses.iter().zip(truth).map(|(g, t)| g * t).sum()),
            &[false; 5],
        );
        for (one, other) in found.factors.iter().zip(truth) {
            assert!((one - other).abs() < 0.03, "{found:?}");
        }
        assert!(found.is_kept.iter().all(|kept| *kept));
    }

    #[test]
    fn a_rare_kind_keeps_its_guess_and_a_limit_is_a_limit() {
        let truth = [9.0, 0.9, 0.9, 0.9, 0.9];
        let all = rows(|guesses| guesses.iter().zip(truth).map(|(g, t)| g * t).sum());
        assert!((fit(&all, &[false; 5]).factors[0] - HIGHEST).abs() < 1e-9);
        assert!((fit(&all, &[true, false, false, false, false]).factors[0] - 1.0).abs() < 1e-9);
    }

    #[test]
    fn a_wild_row_has_no_weight_at_the_end() {
        let mut all = rows(|guesses| guesses.iter().sum::<f64>() * 0.7);
        let clean = fit(&all, &[false; 5]);
        all[9].real *= 40.0;
        all[30].real = 1.0;
        let found = fit(&all, &[false; 5]);
        for (one, other) in found.factors.iter().zip(clean.factors) {
            assert!((one - other).abs() < 1e-3, "{found:?}");
        }
        let thrown: Vec<usize> = (0..all.len()).filter(|at| !found.is_kept[*at]).collect();
        assert_eq!(thrown, [9, 30]);
    }
}
