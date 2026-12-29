//! What a model without a tokenizer file really counts, learned from numbers alone (plan H3, H6). For each request the provider says how many
//! tokens it had, and the plain guess says how much text of each kind was in it. From many such pairs comes a factor for each kind. It is
//! data for one model and no code (plan H3, 2A), and it counts only when pairs that did not make it prove that it is good.
//!
//! Only functions without a clock, a file or chance: the same pairs give the same answer, in whatever order they come.

mod correction;
mod fit;
mod weigh;
mod worth;

pub use correction::{Correction, Count};
pub use weigh::{Weighed, weigh, weigh_body};
pub use worth::{Shortened, WORTH_DAYS, Worth, worth};

use fit::{Row, fit};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

/// So many pairs are kept for a model, and the oldest go first.
pub const MOST_PAIRS: usize = 500;
/// Fewer pairs prove nothing.
pub const LEAST_PAIRS: usize = 40;
/// The pairs have to be of so many different days, or be this many. Those of one afternoon are all of one conversation. A day without a pair
/// is none, so a clock that was wrong for a moment makes no week.
pub const LEAST_DAYS: usize = 8;
pub const ENOUGH_PAIRS: usize = 200;
/// The error on the judging pairs has to be below this (plan G4).
pub const BEST_ERROR: f64 = 0.02;
/// The newest pairs have to fit too. Above this error somebody has to look (plan H6).
pub const NEWEST: usize = 40;
pub const DRIFT: f64 = 0.03;
/// Behind so many of the newest pairs the correction of before is looked for. Nobody knows how many of them another tokenizer has made: when
/// too few are taken away they spoil the rest, and when too many are, the rest is too small to say anything.
const BEHIND: [usize; 5] = [80, 40, 20, 10, 5];

/// A kind with a smaller share of the text than this keeps the plain guess.
const RARE: f64 = 0.01;
/// The margin is the largest error that was seen, and as much again, but at least this.
const LEAST_MARGIN: f64 = 0.05;
/// When more pairs than this are like no others, they are not mistakes: the pairs contradict each other.
const MOST_WILD: f64 = 0.05;
/// So many pairs have to be left to judge.
const LEAST_JUDGES: usize = 5;
const DAY_MS: i64 = 86_400_000;

/// One request: what the plain guess said, and what the provider has counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Pair {
    pub at_ms: i64,
    /// In the order of `CLASSES`.
    pub guesses: [u64; 5],
    /// The plain upper bound of the whole request.
    pub bound: u64,
    /// The whole input. `None`: the provider has refused the request as too long.
    pub reported: Option<u64>,
    /// The window of the model, when somebody knew it.
    pub window: Option<u64>,
}

impl Pair {
    fn plain(&self) -> u64 {
        self.guesses
            .iter()
            .fold(0, |sum, guess| sum.saturating_add(*guess))
    }

    /// `None` for a pair that no honest provider can have made.
    fn row(&self) -> Option<Row> {
        let real = self.reported.filter(|real| *real > 0)?;
        (self.plain() > 0).then(|| Row {
            guesses: self.guesses.map(|guess| guess as f64),
            real: real as f64,
        })
    }

    /// Three of four pairs make a correction and the fourth judges it. The digest of the numbers says which, so nobody can choose, and the
    /// same request is never on both sides.
    fn judges(&self) -> bool {
        let mut digest = Sha256::new();
        for number in self.guesses.iter().chain(&self.reported) {
            digest.update(number.to_be_bytes());
        }
        digest.finalize()[0].is_multiple_of(4)
    }
}

/// Why the plain guess counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    TooFew,
    /// Enough pairs, but all of a few days.
    TooSoon,
    /// The pairs contradict each other, so no factors explain them.
    Disagree,
    /// The error on the pairs that judge is too large, or not smaller than before.
    NotBetter,
    /// A real number was above the new bound.
    AboveBound,
    /// The newest pairs do not fit: another tokenizer stands behind the same name.
    Drifted,
    /// The provider has refused a request that would have had room by the new bound.
    Refused,
}

impl Why {
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::TooFew => "too_few",
            Self::TooSoon => "too_soon",
            Self::Disagree => "disagree",
            Self::NotBetter => "not_better",
            Self::AboveBound => "above_bound",
            Self::Drifted => "drifted",
            Self::Refused => "refused",
        }
    }
}

/// What the pairs say about a model. Either there is a correction, or a reason why there is none.
#[derive(Debug, Clone, PartialEq)]
pub struct Learned {
    /// The pairs that can say something. The same request many times is one.
    pub pairs: usize,
    /// The mean error on the pairs that judge, as a part of the real number: of the plain guess, and of the correction.
    pub error_before: Option<f64>,
    pub error_after: Option<f64>,
    pub correction: Option<Correction>,
    pub why: Option<Why>,
}

/// Works out the correction of a model from all of its pairs. When the newest half of them says something and all of them do not, the newest
/// half counts, and so on: that is how a model gets a new correction after its tokenizer has changed.
#[must_use]
pub fn learn(pairs: &[Pair]) -> Learned {
    let all = in_order(pairs);
    let counted: Vec<Pair> = all
        .iter()
        .filter(|pair| pair.row().is_some())
        .copied()
        .collect();
    let refused: Vec<Pair> = all
        .iter()
        .filter(|pair| pair.reported.is_none())
        .copied()
        .collect();
    let with = |judged: Judged, why: Option<Why>| Learned {
        pairs: counted.len(),
        error_before: judged.before,
        error_after: judged.after,
        correction: judged.correction.filter(|_| why.is_none()),
        why,
    };
    let newest = &counted[counted.len().saturating_sub(NEWEST)..];
    let mut first: Option<Learned> = None;
    let mut size = counted.len();
    while size >= LEAST_PAIRS || first.is_none() {
        let judged = judge(&counted[counted.len() - size..]);
        let why = match (&judged.correction, judged.why) {
            (Some(correction), None) => still_fits(correction, newest, &refused).err(),
            (_, why) => Some(why.unwrap_or(Why::TooFew)),
        };
        if why.is_none() {
            return with(judged, None);
        }
        first.get_or_insert_with(|| with(judged, why));
        size /= 2;
    }
    let mut found = first.unwrap_or_else(|| with(Judged::default(), Some(Why::TooFew)));
    // Without some of the newest pairs there would be a correction, and the newest do not fit it: that has a name of its own.
    let had_another = |behind: usize| {
        let older = judge(&counted[..counted.len().saturating_sub(behind)]);
        let before = older.correction;
        before.is_some_and(|correction| still_fits(&correction, newest, &[]).is_err())
    };
    if matches!(
        found.why,
        Some(Why::Disagree | Why::NotBetter | Why::AboveBound)
    ) && BEHIND.into_iter().any(had_another)
    {
        found.why = Some(Why::Drifted);
    }
    found
}

/// By time, and the same numbers once, with their newest time.
fn in_order(pairs: &[Pair]) -> Vec<Pair> {
    let mut all = pairs.to_vec();
    all.sort_unstable_by(|a, b| b.cmp(a));
    let mut seen = BTreeSet::new();
    all.retain(|pair| {
        seen.insert((
            pair.guesses,
            pair.reported,
            pair.reported.is_none().then_some(pair.window),
        ))
    });
    all.reverse();
    all
}

/// What the judging pairs say about the correction that the others have made.
#[derive(Debug, Clone, Default)]
struct Judged {
    before: Option<f64>,
    after: Option<f64>,
    correction: Option<Correction>,
    why: Option<Why>,
}

fn judge(pairs: &[Pair]) -> Judged {
    let because = |why| Judged {
        why: Some(why),
        ..Judged::default()
    };
    let rows = |judging: bool| -> Vec<Row> {
        let side = pairs.iter().filter(|pair| pair.judges() == judging);
        side.filter_map(Pair::row).collect()
    };
    let (making, judging) = (rows(false), rows(true));
    if pairs.len() < LEAST_PAIRS || judging.len() < LEAST_JUDGES || making.len() < LEAST_PAIRS / 2 {
        return because(Why::TooFew);
    }
    let days: BTreeSet<i64> = pairs
        .iter()
        .map(|pair| pair.at_ms.div_euclid(DAY_MS))
        .collect();
    if days.len() < LEAST_DAYS && pairs.len() < ENOUGH_PAIRS {
        return because(Why::TooSoon);
    }
    let correction = made_of(&making);
    let mean = |wrong: &dyn Fn(&Row) -> f64| {
        judging
            .iter()
            .map(|row| wrong(row).abs() / row.real)
            .sum::<f64>()
            / judging.len() as f64
    };
    let before = mean(&|row| row.plain() - row.real);
    let Some(correction) = correction else {
        return Judged {
            before: Some(before),
            ..because(Why::Disagree)
        };
    };
    let after = mean(&|row| correction.of_request(&row.guesses).0 - row.real);
    let why = if !(after < BEST_ERROR && after < before) {
        Some(Why::NotBetter)
    } else if judging
        .iter()
        .any(|row| row.real > correction.of_request(&row.guesses).1)
    {
        Some(Why::AboveBound)
    } else {
        None
    };
    Judged {
        before: Some(before),
        after: Some(after),
        correction: why.is_none().then_some(correction),
        why,
    }
}

/// `None` when too many rows are like no others.
fn made_of(rows: &[Row]) -> Option<Correction> {
    // How much of the text is of a kind, and how much of that is not the same in every request. A prompt that never changes says nothing
    // about another text of its kind.
    let mean = |of: &dyn Fn(&Row) -> f64| {
        rows.iter().map(|row| of(row) / row.plain()).sum::<f64>() / rows.len() as f64
    };
    let least = |kind: usize| {
        rows.iter()
            .map(|row| row.guesses[kind])
            .fold(f64::INFINITY, f64::min)
    };
    let is_rare: [bool; 5] = std::array::from_fn(|kind| mean(&|row| row.guesses[kind]) < RARE);
    let is_known = std::array::from_fn(|kind| {
        !is_rare[kind] && mean(&|row| row.guesses[kind] - least(kind)) >= RARE
    });
    let found = fit(rows, &is_rare);
    let kept: Vec<&Row> = rows
        .iter()
        .zip(&found.is_kept)
        .filter_map(|(row, kept)| kept.then_some(row))
        .collect();
    if (rows.len() - kept.len()) as f64 > rows.len() as f64 * MOST_WILD {
        return None;
    }
    let largest = kept
        .iter()
        .map(|row| (row.real / row.by(&found.factors) - 1.0).abs())
        .fold(0.0, f64::max);
    let margin = (largest + largest.max(LEAST_MARGIN)).min(1.0);
    Some(Correction {
        factors: found.factors,
        is_known,
        margin,
    })
}

/// Whether the newest pairs still say the same as the correction.
fn still_fits(correction: &Correction, newest: &[Pair], refused: &[Pair]) -> Result<(), Why> {
    let rows: Vec<Row> = newest.iter().filter_map(Pair::row).collect();
    let wrong = |row: &Row| (correction.of_request(&row.guesses).0 - row.real).abs() / row.real;
    let mean = rows.iter().map(wrong).sum::<f64>() / rows.len().max(1) as f64;
    let is_above = |row: &Row| row.real > correction.of_request(&row.guesses).1;
    if mean > DRIFT || rows.iter().any(is_above) {
        return Err(Why::Drifted);
    }
    let from = newest.first().map_or(i64::MIN, |pair| pair.at_ms);
    let let_through = |pair: &&Pair| {
        let bound = correction
            .of_request(&pair.guesses.map(|guess| guess as f64))
            .1;
        pair.at_ms >= from && pair.window.is_some_and(|window| bound < window as f64)
    };
    if refused.iter().any(|pair| let_through(&pair)) {
        return Err(Why::Refused);
    }
    Ok(())
}
