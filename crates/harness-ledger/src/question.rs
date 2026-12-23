//! A question in words, as the search over notes and the search over conversations ask it: which of its words decide, how it
//! is put to the index step by step, and how well a text answers it.
//!
//! The score comes from the text itself. The `bm25` of the index would weigh each word by how many rows of the whole index have it,
//! so it would tell how often a word is said in other projects and in notes that are hidden.

use crate::search_text::{self, exact_terms, fold, word_spans};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// The words of a question that count. The rest of a longer question is passed over.
const MAX_WORDS: usize = 32;
/// How fast more of the same word stops to count, how much the length of a text counts, and the words of a text of usual length.
/// The first two are the usual ones of `bm25`; the third is a constant here, for the reason above.
const SOON_ENOUGH: f64 = 1.2;
const LENGTH_COUNTS: f64 = 0.75;
const USUAL_WORDS: f64 = 100.0;
/// Another form of a word counts half.
const OTHER_FORM: f64 = 0.5;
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
    /// Its words as they were typed, capitals aside.
    pub exact: &'a str,
    /// Its parts as the index has them, folded, and how much a word there counts.
    pub folded: &'a [(&'a str, f64)],
    /// Its parts to show to a person, original or folded.
    pub parts: &'a [&'a str],
}

/// The words of a row that count as one word of the question.
struct Sought<'a> {
    word: usize,
    row: Vec<&'a str>,
    counts: f64,
}

pub(crate) struct Question<'a> {
    words: Vec<&'a Word>,
    /// What to look for in a text, by its first word.
    sought: HashMap<&'a str, Vec<Sought<'a>>>,
    /// The words of the question as they were typed, capitals aside: with their accents, and paths and names in one piece.
    pub exact: Vec<String>,
}

impl<'a> Question<'a> {
    pub fn new(query: &str, words: &'a [Word]) -> Self {
        let words = deciding(words);
        Self {
            exact: exact_words(query, &words),
            sought: sought(&words),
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
    /// the words as typed come first, so that they are among the candidates.
    pub fn exact_order(&self, column: &str, first: usize) -> String {
        order(column, first, self.exact.len())
    }

    /// The words that decide, folded.
    pub fn plain(&self) -> impl Iterator<Item = &str> {
        self.words.iter().map(|word| word.text.as_str())
    }

    /// The same for a folded column and the values of `plain`.
    pub fn plain_order(&self, column: &str, first: usize) -> String {
        order(column, first, self.words.len())
    }

    /// The score of a text, or none when too few words of the question are in it. The steps do not overlap: a text with all words
    /// is before one with other forms, and that one is before one with some of the words.
    pub fn score(&self, text: &Candidate<'_>, step: Step) -> Option<ScoreParts> {
        let (lexical, present) = self.closeness(text.folded, step);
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

    /// How much a text is about the words, from 0 to 1, and how many of them it has. A word counts more when it is said more often
    /// and in a shorter text.
    #[allow(
        clippy::cast_precision_loss,
        reason = "a text has far less than 2^52 words"
    )]
    fn closeness(&self, folded: &[(&str, f64)], step: Step) -> (f64, usize) {
        let mut said = vec![0.0_f64; self.words.len()];
        let mut length = 0;
        for (text, weight) in folded {
            let text: Vec<&str> = split(text).collect();
            length += text.len();
            for (at, word) in text.iter().enumerate() {
                for sought in self.sought.get(word).into_iter().flatten() {
                    let is_asked = step != Step::Words || sought.counts >= 1.0;
                    if is_asked && text[at..].starts_with(&sought.row) {
                        said[sought.word] += weight * sought.counts;
                    }
                }
            }
        }
        let room = 1.0 - LENGTH_COUNTS + LENGTH_COUNTS * length as f64 / USUAL_WORDS;
        let sum: f64 = said
            .iter()
            .map(|often| often / (often + SOON_ENOUGH * room))
            .sum();
        let present = said.iter().filter(|often| **often > 0.0).count();
        (sum / self.words.len().max(1) as f64, present)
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

/// How many of some values are in a column, as an SQL term. The values stand from the place `first` on.
fn order(column: &str, first: usize, values: usize) -> String {
    if values == 0 {
        return NO_ORDER.to_owned();
    }
    let found: Vec<String> = (first..first + values)
        .map(|place| format!("(instr({column}, ?{place}) > 0)"))
        .collect();
    format!("({})", found.join(" + "))
}

/// The words of a text that is folded already.
fn split(folded: &str) -> impl Iterator<Item = &str> {
    folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
}

fn sought<'a>(words: &[&'a Word]) -> HashMap<&'a str, Vec<Sought<'a>>> {
    let mut all: HashMap<&str, Vec<Sought<'_>>> = HashMap::new();
    for (index, word) in words.iter().enumerate() {
        let own = std::iter::once((&word.text, 1.0));
        let others = word.others.iter().map(|other| (other, OTHER_FORM));
        for (text, counts) in own.chain(others) {
            let row: Vec<&str> = split(text).collect();
            if let Some(first) = row.first() {
                all.entry(first).or_default().push(Sought {
                    word: index,
                    row,
                    counts,
                });
            }
        }
    }
    all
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
