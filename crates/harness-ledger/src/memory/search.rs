//! Search over the notes of one project. It goes only as far as it has to: the note that the question names, then the words as they
//! are written or with other accents, then other forms of the words, and only when all that finds nothing, some of the words.
//! Each hit says why it is there. What a search for the AI may not see is left out by the query itself.

use super::Layer;
use crate::codec::enum_of;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::search_text::{self, exact_terms, fold, passage_with, word_spans};
use rusqlite::types::Value as Sql;
use rusqlite::{Connection, Row, params_from_iter};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashSet;

/// The words of a question that count. The rest of a longer question is passed over.
const MAX_WORDS: usize = 32;
/// Notes that are looked at closely for one answer.
const CANDIDATES: u32 = 200;
/// The hits of one answer, at most.
pub const MAX_HITS: u32 = 100;
/// The conflicts that one hit names, at most (contract `MemoryHit`).
const MAX_CONFLICTS: u32 = 16;
/// The columns of the index: a word in the title says more than one in the text.
const RANK: &str = "bm25(memory_fts, 0, 0, 0, 4.0, 1.0, 2.0, 0.5)";
/// A term of an order that says nothing. SQLite would read a plain 0 as the number of a column.
const NO_ORDER: &str = "(0 + 0)";
/// What the AI may see of a note at the moment `?1`.
const IN_FORCE: &str = "n.probation = 0 AND n.ai_visible = 1 AND n.valid_from <= ?1 AND (n.valid_to IS NULL OR n.valid_to > ?1)";

/// One word of a question, with the words that count as the same.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Word {
    /// The word, folded.
    pub text: String,
    /// Its forms and aliases, folded. One of several words stands for these words in a row.
    pub others: Vec<String>,
    /// True for a word that says little about a note, such as an article.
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

/// A question to the index.
#[derive(Debug, Clone, Copy)]
pub struct Search<'a> {
    pub project_id: &'a str,
    /// The question as it was typed.
    pub query: &'a str,
    /// The words of the question, from [`words`].
    pub words: &'a [Word],
    /// True when the AI reads the answer. False for a person, who sees what waits, what has ended and what is hidden from the AI.
    pub for_ai: bool,
    pub limit: u32,
    /// Only these notes, in any order, whether or not a word of the question is in them. A search by meaning asks like this,
    /// so that the index alone decides what may be seen.
    pub among: Option<&'a [String]>,
}

/// One hit of a search: a passage of a note, with the parts of its score (contract `MemoryHit`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryHit {
    pub note_id: String,
    pub rel_path: String,
    pub project_id: String,
    pub layer: Layer,
    pub title: String,
    pub passage: String,
    pub valid_from: String,
    pub stale: bool,
    pub search_mode: String,
    pub score: ScoreParts,
    pub conflicts_with: Vec<String>,
}

/// The parts of a score, each from 0 to 1. Keyword search has no embedding, so `semantic` is absent.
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
enum Step {
    Words,
    Forms,
    Some,
    /// The caller named the notes.
    Named,
}

struct Found {
    note_id: String,
    rel_path: String,
    layer: String,
    title: String,
    about_key: Option<String>,
    content_sha256: String,
    valid_from: String,
    is_over: bool,
    body: String,
    tags: String,
    exact: String,
    rank: f64,
}

/// Answers a question, the best hit first.
pub fn search(ledger: &Ledger, asked: &Search<'_>) -> Result<Vec<MemoryHit>> {
    if !(1..=MAX_HITS).contains(&asked.limit) {
        return Err(LedgerError::ContractRule {
            path: "/limit".into(),
            message: format!("an answer has one to {MAX_HITS} hits"),
        });
    }
    let words = deciding(asked.words);
    if words.is_empty() && asked.among.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/query".into(),
            message: "the search needs at least one word".into(),
        });
    }
    let now = ledger.now();
    ledger.read(|connection| {
        let question = Question {
            connection,
            asked,
            exact: exact_words(asked.query, &words),
            words,
            now: &now,
        };
        question.answer()
    })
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

/// The words of the question as they were typed, capitals aside: with their accents, and paths and names in one piece. Only
/// those with a word that decides.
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

struct Question<'a> {
    connection: &'a Connection,
    asked: &'a Search<'a>,
    words: Vec<&'a Word>,
    exact: Vec<String>,
    now: &'a str,
}

impl Question<'_> {
    fn answer(&self) -> Result<Vec<MemoryHit>> {
        let limit = self.asked.limit as usize;
        if let Some(among) = self.asked.among {
            return self.hits(self.named(among)?, Step::Named, limit);
        }
        let name = self.asked.query.trim().to_owned();
        let mut hits = self.hits(self.named(&[name])?, Step::Named, limit)?;
        for step in [Step::Words, Step::Forms, Step::Some] {
            let is_enough = match step {
                Step::Some => !hits.is_empty(),
                _ => hits.len() >= limit,
            };
            if is_enough {
                break;
            }
            let Some(expression) = self.expression(step) else {
                continue;
            };
            let mut found = self.matching(&expression)?;
            found.retain(|found| hits.iter().all(|hit| hit.note_id != found.note_id));
            hits.extend(self.hits(found, step, limit - hits.len())?);
        }
        Ok(hits)
    }

    /// The question for the index. Each word is quoted, so nothing in it can act as an operator.
    fn expression(&self, step: Step) -> Option<String> {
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

    fn select(&self, rank: &str, exact: &str, rest: &str) -> String {
        let visible = if self.asked.for_ai {
            IN_FORCE
        } else {
            "?1 = ?1"
        };
        format!(
            "SELECT n.note_id, n.rel_path, n.layer, n.title, n.about_key, n.content_sha256, n.valid_from,
                    n.valid_to IS NOT NULL AND n.valid_to <= ?1, f.body_original, n.tags_json, f.exact_terms, {rank}
             FROM memory_fts f JOIN memory_notes n ON n.fts_id = f.rowid
             WHERE n.project_id = ?2 AND {visible} AND {rest}
             ORDER BY {exact} DESC, {rank}, n.note_id LIMIT {CANDIDATES}"
        )
    }

    fn matching(&self, expression: &str) -> Result<Vec<Found>> {
        // Notes with the words as typed come first, so that they are among the candidates whatever the ranking says.
        let exact: Vec<String> = (0..self.exact.len())
            .map(|index| format!("(instr(f.exact_terms, ?{}) > 0)", index + 4))
            .collect();
        let exact = if exact.is_empty() {
            NO_ORDER.to_owned()
        } else {
            exact.join(" + ")
        };
        let given = [self.now, self.asked.project_id, expression];
        let given = given
            .into_iter()
            .chain(self.exact.iter().map(String::as_str));
        self.rows(&self.select(RANK, &exact, "memory_fts MATCH ?3"), given)
    }

    /// Notes by ID or path, as far as they may be seen.
    fn named(&self, names: &[String]) -> Result<Vec<Found>> {
        let names = &names[..names.len().min(CANDIDATES as usize)];
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let places: Vec<String> = (0..names.len())
            .map(|index| format!("?{}", index + 3))
            .collect();
        let places = places.join(", ");
        let rest = format!("(n.note_id IN ({places}) OR n.rel_path IN ({places}))");
        let given = [self.now, self.asked.project_id];
        let given = given.into_iter().chain(names.iter().map(String::as_str));
        self.rows(&self.select("0.0", NO_ORDER, &rest), given)
    }

    fn rows<'b>(&self, sql: &str, given: impl Iterator<Item = &'b str>) -> Result<Vec<Found>> {
        let mut statement = self.connection.prepare_cached(sql)?;
        let given = params_from_iter(given.map(|text| Sql::Text(text.to_owned())));
        let rows = statement.query_map(given, found_of)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn hits(&self, found: Vec<Found>, step: Step, limit: usize) -> Result<Vec<MemoryHit>> {
        let mut scored: Vec<(ScoreParts, Found)> = found
            .into_iter()
            .filter_map(|found| Some((self.score(&found, step)?, found)))
            .collect();
        scored.sort_by(|(a, one), (b, other)| {
            b.fused
                .partial_cmp(&a.fused)
                .unwrap_or(Ordering::Equal)
                .then_with(|| other.valid_from.cmp(&one.valid_from))
                .then_with(|| one.note_id.cmp(&other.note_id))
        });
        scored.truncate(limit);
        let wanted: Vec<Vec<String>> = self
            .words
            .iter()
            .map(|word| {
                std::iter::once(&word.text)
                    .chain(&word.others)
                    .cloned()
                    .collect()
            })
            .collect();
        scored
            .into_iter()
            .map(|(score, found)| {
                // The search matched the folded text; the passage is cut from the body as it was written.
                let passage = passage_with(&found.body, &wanted);
                Ok(MemoryHit {
                    conflicts_with: self.conflicts(&found)?,
                    passage: if passage.is_empty() {
                        found.title.clone()
                    } else {
                        passage
                    },
                    layer: enum_of(&found.layer)?,
                    note_id: found.note_id,
                    rel_path: found.rel_path,
                    project_id: self.asked.project_id.to_owned(),
                    title: found.title,
                    valid_from: found.valid_from,
                    stale: found.is_over,
                    search_mode: "keyword".into(),
                    score,
                })
            })
            .collect()
    }

    /// The score of a note, or none when too few words of the question are in it. The steps do not overlap: a note with all words
    /// is before one with other forms, and that one is before one with some of the words.
    fn score(&self, found: &Found, step: Step) -> Option<ScoreParts> {
        // FTS5 `bm25` is negative for a match, and more negative is better.
        let magnitude = (-found.rank).max(0.0);
        let lexical = magnitude / (1.0 + magnitude);
        let there = self
            .exact
            .iter()
            .filter(|word| has_word(&found.exact, word))
            .count();
        let exact_terms = share(there, self.exact.len());
        let (fused, reason) = match step {
            Step::Named => (1.0, "this note was named".to_owned()),
            Step::Words => {
                let reason = if exact_terms >= 1.0 {
                    "the words as they were typed"
                } else {
                    "the words, with other accents or signs between them"
                };
                (0.7 + 0.2 * exact_terms + 0.1 * lexical, reason.to_owned())
            }
            Step::Forms => {
                let reason = format!(
                    "other forms of the words: {}",
                    self.forms_in(found).join(", ")
                );
                (0.4 + 0.2 * exact_terms + 0.1 * lexical, reason)
            }
            Step::Some => {
                let folded: Vec<String> =
                    search_text::words(&format!("{} {} {}", found.title, found.body, found.tags));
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

    /// Up to three words of the note that stand for a word of the question, as they are written there.
    fn forms_in(&self, found: &Found) -> Vec<String> {
        let mut forms: Vec<String> = Vec::new();
        for text in [&found.title, &found.body, &found.tags] {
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

    /// Other notes with the same subject and another text. Whoever reads the hit learns that there is more than one answer.
    fn conflicts(&self, found: &Found) -> Result<Vec<String>> {
        let (Some(subject), false) = (&found.about_key, found.is_over) else {
            return Ok(Vec::new());
        };
        // A person sees what the AI may not, but a note that has ended is in conflict with nothing.
        let visible = if self.asked.for_ai {
            IN_FORCE
        } else {
            "(n.valid_to IS NULL OR n.valid_to > ?1)"
        };
        let mut statement = self.connection.prepare_cached(&format!(
            "SELECT n.note_id FROM memory_notes n WHERE n.project_id = ?2 AND n.about_key = ?3 AND n.note_id <> ?4
               AND n.content_sha256 <> ?5 AND {visible} ORDER BY n.valid_from DESC, n.note_id LIMIT {MAX_CONFLICTS}"
        ))?;
        let rows = statement.query_map(
            [
                self.now,
                self.asked.project_id,
                subject,
                &found.note_id,
                &found.content_sha256,
            ],
            |row| row.get(0),
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

fn found_of(row: &Row<'_>) -> rusqlite::Result<Found> {
    Ok(Found {
        note_id: row.get(0)?,
        rel_path: row.get(1)?,
        layer: row.get(2)?,
        title: row.get(3)?,
        about_key: row.get(4)?,
        content_sha256: row.get(5)?,
        valid_from: row.get(6)?,
        is_over: row.get(7)?,
        body: row.get(8)?,
        tags: row.get(9)?,
        exact: row.get(10)?,
        rank: row.get(11)?,
    })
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

/// Whether a word of the question is among the folded words of a note, itself or in another form.
fn is_in(folded: &[String], word: &Word) -> bool {
    std::iter::once(&word.text).chain(&word.others).any(|text| {
        let parts: Vec<&str> = text.split(' ').collect();
        folded
            .windows(parts.len())
            .any(|window| window.iter().zip(&parts).all(|(a, b)| a == b))
    })
}
