//! A question in words, as the search over notes and the search over conversations ask it: which of its words decide, how it
//! is put to the index step by step, and how well a text answers it.

use crate::search_text::{self, exact_terms, fold, word_spans};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// The words of a question that count. The rest of a longer question is passed over.
const MAX_WORDS: usize = 32;
/// A term of an order that says nothing. SQLite would read a plain 0 as the number of a column.
pub(crate) const NO_ORDER: &str = "(0 + 0)";

/// One word of a question, with the words that count as the same.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Word {
    /// The word, folded.
    pub text: String,
    /// Its forms and aliases, folded. One of several words stands for these words in a row.
    pub others: Vec<String>,
    /// True for a word that says little about a text, such as an article.
    pub is_filler: bool,
}

/// The words of a question without any other forms.
#[must_use]
pub fn words(query: &str) -> Vec<Word> {
    search_text::words(query)
        .into_iter()
        .map(|text| Word {
            text,
            ..Word::default()
        })
        .collect()
}

/// The parts of a score, each from 0 to 1. A search by words has no embedding, so `semantic` is absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScoreParts {
    pub lexical: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub semantic: Option<f64>,
    pub exact_terms: f64,
    pub fused: f64,
    pub reason: String,
}

/// How far a search had to go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Words,
    Forms,
    Some,
    /// The caller named the texts.
    Named,
}

/// What the index has of one text.
pub(crate) struct Candidate<'a> {
    /// `bm25` of FTS5: negative for a match, and more negative is better.
    pub rank: f64,
    /// Its words as they were typed, capitals aside.
    pub exact: &'a str,
    /// Its parts, original or folded.
    pub parts: &'a [&'a str],
}

pub(crate) struct Question<'a> {
    words: Vec<&'a Word>,
    /// The words of the question as they were typed, capitals aside: with their accents, and paths and names in one piece.
    pub exact: Vec<String>,
}

impl<'a> Question<'a> {
    pub fn new(query: &str, words: &'a [Word]) -> Self {
        let words = deciding(words);
        Self {
            exact: exact_words(query, &words),
            words,
        }
    }

    pub const fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    /// The question for the index, or nothing when this step adds nothing. Each word is quoted, so nothing in it can act as an
    /// operator.
    pub fn expression(&self, step: Step) -> Option<String> {
        let quoted = |text: &str| format!("\"{}\"", search_text::words(text).join(" "));
        let one = |word: &&Word| {
            let others = word.others.iter().filter(|_| step != Step::Words);
            let all: Vec<String> = std::iter::once(&word.text)
                .chain(others)
                .map(|text| quoted(text))
                .collect();
            format!("({})", all.join(" OR "))
        };
        let has_others = self.words.iter().any(|word| !word.others.is_empty());
        let groups: Vec<String> = self.words.iter().map(one).collect();
        match step {
            Step::Words => Some(groups.join(" AND ")),
            Step::Forms if has_others => Some(groups.join(" AND ")),
            Step::Some if groups.len() > 1 => Some(groups.join(" OR ")),
            _ => None,
        }
    }

    /// How many of the typed words are in `column`, as an SQL term. Its values are `exact`, from the place `first` on. Texts with
    /// the words as typed come first, so that they are among the candidates whatever the ranking says.
    pub fn exact_order(&self, column: &str, first: usize) -> String {
        let found: Vec<String> = (0..self.exact.len())
            .map(|index| format!("(instr({column}, ?{}) > 0)", index + first))
            .collect();
        if found.is_empty() {
            NO_ORDER.to_owned()
        } else {
            found.join(" + ")
        }
    }

    /// The score of a text, or none when too few words of the question are in it. The steps do not overlap: a text with all words
    /// is before one with other forms, and that one is before one with some of the words.
    pub fn score(&self, text: &Candidate<'_>, step: Step) -> Option<ScoreParts> {
        let magnitude = (-text.rank).max(0.0);
        let lexical = magnitude / (1.0 + magnitude);
        let there = self
            .exact
            .iter()
            .filter(|word| has_word(text.exact, word))
            .count();
        let exact_terms = share(there, self.exact.len());
        let (fused, reason) = match step {
            Step::Named => (1.0, "it was named".to_owned()),
            Step::Words => {
                let reason = if exact_terms >= 1.0 {
                    "the words as they were typed"
                } else {
                    "the words, with other accents or signs between them"
                };
                (0.7 + 0.2 * exact_terms + 0.1 * lexical, reason.to_owned())
            }
            Step::Forms => (
                0.4 + 0.2 * exact_terms + 0.1 * lexical,
                self.forms_reason(text.parts),
            ),
            Step::Some => {
                let folded = search_text::words(&text.parts.join(" "));
                let present = self
                    .words
                    .iter()
                    .filter(|word| is_in(&folded, word))
                    .count();
                if present * 2 < self.words.len() {
                    return None;
                }
                let part = share(present, self.words.len());
                let reason = format!("{present} of the {} words", self.words.len());
                (0.4 * part * (0.8 + 0.2 * lexical), reason)
            }
        };
        Some(ScoreParts {
            lexical,
            semantic: None,
            exact_terms,
            fused: fused.min(1.0),
            reason,
        })
    }

    pub fn forms_reason(&self, parts: &[&str]) -> String {
        format!(
            "other forms of the words: {}",
            self.forms_in(parts).join(", ")
        )
    }

    /// Up to three words of the text that stand for a word of the question, as they are written there.
    fn forms_in(&self, parts: &[&str]) -> Vec<String> {
        let mut forms: Vec<String> = Vec::new();
        for text in parts {
            for (start, end) in word_spans(text) {
                let word = fold(&text[start..end]);
                let is_other = self.words.iter().any(|asked| {
                    asked.text != word
                        && asked
                            .others
                            .iter()
                            .any(|other| other.split(' ').any(|part| part == word))
                });
                let written: String = text[start..end].chars().take(40).collect();
                if is_other && !forms.contains(&written) {
                    forms.push(written);
                }
                if forms.len() == 3 {
                    return forms;
                }
            }
        }
        forms
    }

    /// The words that count as one, for the passage.
    pub fn wanted(&self) -> Vec<Vec<String>> {
        self.words
            .iter()
            .map(|word| {
                std::iter::once(&word.text)
                    .chain(&word.others)
                    .cloned()
                    .collect()
            })
            .collect()
    }
}

/// The words that decide: without fillers, unless there is nothing else, and each word once.
fn deciding(words: &[Word]) -> Vec<&Word> {
    let only_fillers = words.iter().all(|word| word.is_filler);
    let mut seen = HashSet::new();
    words
        .iter()
        .filter(|word| (only_fillers || !word.is_filler) && seen.insert(word.text.as_str()))
        .take(MAX_WORDS)
        .collect()
}

/// The typed words of the question that have a word which decides.
fn exact_words(query: &str, words: &[&Word]) -> Vec<String> {
    let mut seen = HashSet::new();
    query
        .split_whitespace()
        .map(|word| exact_terms(word.trim_matches(|c: char| !c.is_alphanumeric())))
        .filter(|typed| {
            let parts = search_text::words(typed);
            parts
                .iter()
                .any(|part| words.iter().any(|word| word.text == *part))
                && seen.insert(typed.clone())
        })
        .take(MAX_WORDS)
        .collect()
}

#[allow(
    clippy::cast_precision_loss,
    reason = "both numbers are far below 2^52"
)]
fn share(part: usize, all: usize) -> f64 {
    if all == 0 {
        0.0
    } else {
        part as f64 / all as f64
    }
}

/// Whether a word is in a text on its own and not as a part of a longer one.
fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + word.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

/// Whether a word of the question is among the folded words of a text, itself or in another form.
fn is_in(folded: &[String], word: &Word) -> bool {
    std::iter::once(&word.text).chain(&word.others).any(|text| {
        let parts: Vec<&str> = text.split(' ').collect();
        folded
            .windows(parts.len())
            .any(|window| window.iter().zip(&parts).all(|(a, b)| a == b))
    })
}
