//! Whether our count is the count of the server (plan H6). A sample is an input exactly as the server got it, with the
//! number of tokens that the server reported. Only samples of every kind of text that all agree make a profile `exact`.
//! Samples that differ say how much: a factor and an error for each kind of text.

use super::class::{CLASSES, index};
use harness_protocol::contracts_generated::tokenizer_generated::TextClass;
use serde::{Deserialize, Serialize};

/// An input of the server and what the server said about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    pub text_class: TextClass,
    /// The whole serialized prompt, with the marks of the chat template.
    pub input: String,
    /// The prompt tokens that the server reported.
    pub tokens: u64,
}

/// A sample below this size agrees by chance.
pub const SMALLEST_SAMPLE: u64 = 16;
/// The error of a count that nobody compared, in percent.
pub const UNTESTED_MARGIN: f64 = 10.0;
/// From this mean error on somebody has to look for the reason (plan H6).
const DIAGNOSIS_FROM: f64 = 0.03;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// No samples.
    NotTested,
    /// Every sample agrees and every kind of text has one.
    Passed,
    /// Every sample agrees, but a kind of text is missing or a sample is too small.
    Incomplete,
    /// Every sample is wrong by the same number, whatever its size: the chat template is another one. No factor heals that.
    TemplateMismatch,
    /// The samples differ. The factors are made from them.
    Corrected,
    /// The samples differ by more than any factor allows: this is not the tokenizer of the model.
    WrongTokenizer,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Parity {
    pub verdict: Verdict,
    /// A factor for each kind of text, in the order of `CLASSES`.
    pub corrections: [f64; 5],
    /// The error for each kind of text, in percent.
    pub margins: [f64; 5],
    /// Tokens that the server adds to every input.
    pub offset: i64,
    /// Mean absolute error before any correction, as a fraction.
    pub mape: Option<f64>,
}

impl Parity {
    pub const fn untested() -> Self {
        Self {
            verdict: Verdict::NotTested,
            corrections: [1.0; 5],
            margins: [UNTESTED_MARGIN; 5],
            offset: 0,
            mape: None,
        }
    }

    /// The mean error is so large that it needs a reason, not only a factor.
    #[must_use]
    pub fn needs_diagnosis(&self) -> bool {
        self.mape.is_some_and(|mape| mape > DIAGNOSIS_FROM)
    }
}

/// Compares the samples with our counts of the same inputs, which come in the same order.
#[must_use]
pub fn judge(samples: &[Sample], counts: &[u64]) -> Parity {
    let pairs: Vec<(usize, f64, f64)> = samples
        .iter()
        .zip(counts)
        .map(|(sample, count)| {
            (
                index(sample.text_class),
                *count as f64,
                sample.tokens as f64,
            )
        })
        .collect();
    let mut parity = Parity::untested();
    if pairs.is_empty() {
        return parity;
    }
    let errors: f64 = pairs
        .iter()
        .map(|(_, ours, theirs)| ((ours - theirs) / theirs.max(1.0)).abs())
        .sum();
    parity.mape = Some(errors / pairs.len() as f64);
    if pairs.iter().all(|(_, ours, theirs)| ours == theirs) {
        let covered = CLASSES.iter().all(|class| {
            samples
                .iter()
                .any(|sample| sample.text_class == *class && sample.tokens >= SMALLEST_SAMPLE)
        });
        parity.verdict = if covered {
            Verdict::Passed
        } else {
            Verdict::Incomplete
        };
        return parity;
    }
    if let Some(offset) = constant_offset(&pairs) {
        parity.verdict = Verdict::TemplateMismatch;
        parity.offset = offset;
        return parity;
    }
    parity.verdict = Verdict::Corrected;
    let mut largest = UNTESTED_MARGIN;
    for class in 0..CLASSES.len() {
        let mine: Vec<(f64, f64)> = pairs
            .iter()
            .filter(|pair| pair.0 == class)
            .map(|pair| (pair.1, pair.2))
            .collect();
        if mine.is_empty() {
            continue;
        }
        let (ours, theirs) = mine
            .iter()
            .fold((0.0, 0.0), |sum, pair| (sum.0 + pair.0, sum.1 + pair.1));
        let factor = theirs / f64::max(ours, 1.0);
        if !(0.5..=2.0).contains(&factor) {
            parity.verdict = Verdict::WrongTokenizer;
        }
        parity.corrections[class] = factor.clamp(0.5, 2.0);
        // The bound has to hold for the worst sample and not for the mean one, and unseen texts are worse than seen ones.
        let worst = mine
            .iter()
            .map(|(ours, theirs)| theirs / f64::max(ours * parity.corrections[class], 1.0) - 1.0)
            .fold(0.0, f64::max);
        parity.margins[class] = (worst * 200.0).max(UNTESTED_MARGIN);
        largest = largest.max(parity.margins[class]);
    }
    for (class, margin) in parity.margins.iter_mut().enumerate() {
        if !pairs.iter().any(|pair| pair.0 == class) {
            *margin = largest;
        }
    }
    if parity.margins.iter().any(|margin| *margin > 100.0) {
        parity.verdict = Verdict::WrongTokenizer;
    }
    parity
}

/// The one number by which every sample is wrong, when the samples have different sizes.
fn constant_offset(pairs: &[(usize, f64, f64)]) -> Option<i64> {
    let first = pairs.first().map(|(_, ours, theirs)| theirs - ours)?;
    let same = pairs.iter().all(|(_, ours, theirs)| theirs - ours == first);
    let sizes = pairs.iter().map(|pair| pair.1);
    let (small, large) = (
        sizes.clone().fold(f64::MAX, f64::min),
        sizes.fold(0.0, f64::max),
    );
    (pairs.len() >= 3 && same && large >= small * 2.0).then_some(first as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(text_class: TextClass, tokens: u64) -> Sample {
        Sample {
            text_class,
            input: String::new(),
            tokens,
        }
    }

    fn every_class(tokens: u64) -> Vec<Sample> {
        CLASSES.iter().map(|class| sample(*class, tokens)).collect()
    }

    #[test]
    fn only_equal_counts_for_every_kind_of_text_pass() {
        assert_eq!(judge(&[], &[]).verdict, Verdict::NotTested);
        assert_eq!(judge(&every_class(40), &[40; 5]).verdict, Verdict::Passed);
        assert_eq!(
            judge(&every_class(40)[..4], &[40; 4]).verdict,
            Verdict::Incomplete
        );
        assert_eq!(
            judge(&every_class(SMALLEST_SAMPLE - 1), &[SMALLEST_SAMPLE - 1; 5]).verdict,
            Verdict::Incomplete
        );
        assert_eq!(
            judge(&every_class(40), &[40, 40, 40, 40, 41]).verdict,
            Verdict::Corrected
        );
    }

    #[test]
    fn the_same_difference_at_every_size_is_another_template_and_makes_no_factor() {
        let samples = [
            sample(TextClass::Greek, 27),
            sample(TextClass::Code, 107),
            sample(TextClass::English, 1007),
        ];
        let parity = judge(&samples, &[20, 100, 1000]);
        assert_eq!(
            (parity.verdict, parity.offset),
            (Verdict::TemplateMismatch, 7)
        );
        assert_eq!(parity.corrections, [1.0; 5]);
        // Samples of one size cannot tell a template from a factor.
        let parity = judge(&every_class(107), &[100; 5]);
        assert_eq!((parity.verdict, parity.offset), (Verdict::Corrected, 0));
    }

    #[test]
    fn each_kind_of_text_has_its_own_factor_and_its_bound_holds_for_the_worst_sample() {
        let samples = [
            sample(TextClass::Greek, 120),
            sample(TextClass::Greek, 260),
            sample(TextClass::English, 100),
            sample(TextClass::Code, 97),
        ];
        let counts = [100, 200, 100, 100];
        let parity = judge(&samples, &counts);
        assert_eq!(parity.verdict, Verdict::Corrected);
        for (sample, count) in samples.iter().zip(counts) {
            let class = index(sample.text_class);
            let bound =
                count as f64 * parity.corrections[class] * (1.0 + parity.margins[class] / 100.0);
            assert!(bound >= sample.tokens as f64, "{sample:?}: {bound}");
        }
        assert!(
            parity.corrections[0] > 1.2
                && parity.corrections[1] == 1.0
                && parity.corrections[2] < 1.0
        );
        let worst = parity.margins.iter().copied().fold(0.0, f64::max);
        assert_eq!(
            parity.margins[index(TextClass::ToolSchema)],
            worst,
            "a kind that nobody tested gets the largest error"
        );
    }

    #[test]
    fn a_mean_error_above_three_percent_asks_for_a_reason() {
        assert!(!judge(&every_class(100), &[98; 5]).needs_diagnosis());
        assert!(judge(&every_class(100), &[96; 5]).needs_diagnosis());
        assert!(!Parity::untested().needs_diagnosis());
    }

    #[test]
    fn a_tokenizer_of_another_model_is_named_as_such() {
        assert_eq!(
            judge(&every_class(300), &[100; 5]).verdict,
            Verdict::WrongTokenizer
        );
        let wild = [sample(TextClass::Greek, 100), sample(TextClass::Greek, 340)];
        assert_eq!(judge(&wild, &[200, 200]).verdict, Verdict::WrongTokenizer);
        // A server that reports nothing gives a zero, and that must not divide.
        assert!(
            judge(&every_class(0), &[0; 5])
                .mape
                .is_some_and(f64::is_finite)
        );
    }
}
