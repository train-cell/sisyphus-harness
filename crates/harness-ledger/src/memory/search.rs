//! Search over the notes of one project. It goes only as far as it has to: the note that the question names, then the words as they
//! are written or with other accents, then other forms of the words, and only when all that finds nothing, some of the words.
//! Each hit says why it is there. What a search for the AI may not see is left out by the query itself.

use super::Layer;
use crate::codec::enum_of;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::question::{Candidate, NO_ORDER, Question, ScoreParts, Step, Word};
use crate::search_text::passage_shown;
use rusqlite::types::Value as Sql;
use rusqlite::{Connection, Row, params_from_iter};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// Notes that are looked at closely for one answer.
const CANDIDATES: u32 = 200;
/// The hits of one answer, at most.
pub const MAX_HITS: u32 = 100;
/// The conflicts that one hit names, at most (contract `MemoryHit`).
const MAX_CONFLICTS: u32 = 16;
/// How much a word counts in the title, in the text and in the tags.
const IN_TITLE: f64 = 4.0;
const IN_TEXT: f64 = 1.0;
const IN_TAGS: f64 = 2.0;
/// What the AI may see of a note at the moment `?1`.
const IN_FORCE: &str = "n.probation = 0 AND n.ai_visible = 1 AND n.valid_from <= ?1 AND (n.valid_to IS NULL OR n.valid_to > ?1)";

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
    /// Title, text and tags as the index has them.
    folded: [String; 3],
}

/// Answers a question, the best hit first.
pub fn search(ledger: &Ledger, asked: &Search<'_>) -> Result<Vec<MemoryHit>> {
    search_shown(ledger, asked, &|text| text.as_bytes().to_vec())
}

/// The same, with passages that show of a note only what `shown` leaves of its whole text (see `passage_shown`).
pub fn search_shown(
    ledger: &Ledger,
    asked: &Search<'_>,
    shown: &dyn Fn(&str) -> Vec<u8>,
) -> Result<Vec<MemoryHit>> {
    if !(1..=MAX_HITS).contains(&asked.limit) {
        return Err(LedgerError::ContractRule {
            path: "/limit".into(),
            message: format!("an answer has one to {MAX_HITS} hits"),
        });
    }
    let question = Question::new(asked.query, asked.words);
    if question.is_empty() && asked.among.is_none() {
        return Err(LedgerError::ContractRule {
            path: "/query".into(),
            message: "the search needs at least one word".into(),
        });
    }
    let now = ledger.now();
    ledger.read(|connection| {
        let search = Notes {
            connection,
            asked,
            question,
            now: &now,
            shown,
        };
        search.answer()
    })
}

struct Notes<'a> {
    connection: &'a Connection,
    asked: &'a Search<'a>,
    question: Question<'a>,
    now: &'a str,
    shown: &'a dyn Fn(&str) -> Vec<u8>,
}

impl Notes<'_> {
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
            let Some(expression) = self.question.expression(step) else {
                continue;
            };
            let mut found = self.matching(&expression, step)?;
            found.retain(|found| hits.iter().all(|hit| hit.note_id != found.note_id));
            hits.extend(self.hits(found, step, limit - hits.len())?);
        }
        Ok(hits)
    }

    fn select(&self, order: &str, rest: &str) -> String {
        let visible = if self.asked.for_ai {
            IN_FORCE
        } else {
            "?1 = ?1"
        };
        format!(
            "SELECT n.note_id, n.rel_path, n.layer, n.title, n.about_key, n.content_sha256, n.valid_from,
                    n.valid_to IS NOT NULL AND n.valid_to <= ?1, f.body_original, n.tags_json, f.exact_terms,
                    f.title, f.body, f.tags
             FROM memory_fts f JOIN memory_notes n ON n.fts_id = f.rowid
             WHERE n.project_id = ?2 AND {visible} AND {rest}
             ORDER BY {order}, n.note_id LIMIT {CANDIDATES}"
        )
    }

    /// The notes that match, the most promising ones when there are too many: with the words as typed, with more of the words, with
    /// words in the title, and the shorter ones.
    fn matching(&self, expression: &str, step: Step) -> Result<Vec<Found>> {
        let question = &self.question;
        let plain = 4 + question.exact.len();
        let typed = question.exact_order("f.exact_terms", 4);
        let words = match step {
            // All of them are in each of these notes.
            Step::Words => NO_ORDER.to_owned(),
            _ => question.plain_order("f.body", plain),
        };
        let title = question.plain_order("f.title", plain);
        let order = format!("{typed} DESC, {words} DESC, {title} DESC, length(f.body)");
        let given = [self.now, self.asked.project_id, expression];
        let given = given
            .into_iter()
            .chain(question.exact.iter().map(String::as_str))
            .chain(question.plain());
        self.rows(&self.select(&order, "memory_fts MATCH ?3"), given)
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
        self.rows(&self.select(NO_ORDER, &rest), given)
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
            .filter_map(|found| {
                let [title, body, tags] = &found.folded;
                let text = Candidate {
                    exact: &found.exact,
                    folded: &[(title, IN_TITLE), (body, IN_TEXT), (tags, IN_TAGS)],
                    parts: &[&found.title, &found.body, &found.tags],
                };
                Some((self.question.score(&text, step)?, found))
            })
            .collect();
        scored.sort_by(|(a, one), (b, other)| {
            b.fused
                .partial_cmp(&a.fused)
                .unwrap_or(Ordering::Equal)
                .then_with(|| other.valid_from.cmp(&one.valid_from))
                .then_with(|| one.note_id.cmp(&other.note_id))
        });
        scored.truncate(limit);
        let wanted = self.question.wanted();
        scored
            .into_iter()
            .map(|(score, found)| {
                // The search matched the folded text; the passage is cut from the body as it was written.
                let passage = passage_shown(&found.body, &(self.shown)(&found.body), &wanted).text;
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
        folded: [row.get(11)?, row.get(12)?, row.get(13)?],
    })
}
