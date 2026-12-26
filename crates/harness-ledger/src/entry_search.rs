//! Search over what was said and done in past conversations (plan §9.1 "Session search", H7). It asks the same kind of
//! question as the search over notes. Each hit names the exact place: session, turn, entry and the characters of the passage.
//! What lies outside the asked project is left out by the query itself, so nothing tells that it exists.

use crate::clock::utc_input;
use crate::codec::{enum_of, text_of};
use crate::entries::SEARCH_ROW;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::question::{Candidate, NO_ORDER, Question, ScoreParts, Step, Word};
use crate::search_text::passage_shown;
use harness_protocol::contracts_generated::memory_generated::SessionRole;
use harness_protocol::contracts_generated::run_generated::{Surface, TerminalState};
use rusqlite::types::{Type, Value as Sql};
use rusqlite::{Connection, OptionalExtension, Row, params_from_iter};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// Entries that are looked at closely in one step.
const CANDIDATES: u32 = 200;
/// The hits of one page, at most.
pub const MAX_HITS: u32 = 50;
/// The copies that one hit names, at most.
const MAX_COPIES: usize = 16;
/// The project of what has none.
pub const HOME: &str = "home";
/// The project of an entry: its own, else the one of its session, else `home`. Its text is stored for the same project.
const PROJECT: &str = "coalesce(nullif(f.project_id, ''), s.project_id, 'home')";

/// True for a conversation of which every run was free to leave this computer and worked with a model somewhere else. So must be each
/// conversation that it was forked from, because it holds their words. A run can go on with another model, and says so each time it begins,
/// so all its events count. What nobody can tell stays here: a conversation without a run, a run of which an event is missing, one that has
/// asked a model before it says where that is, one that has an answer of a model and never says it, a setup that does not say it, and a
/// damaged row.
const MAY_LEAVE: &str = "EXISTS (SELECT 1 FROM runs r WHERE r.session_id = s.session_id)
    AND NOT EXISTS (
      WITH RECURSIVE line(session_id) AS (
        SELECT s.session_id
        UNION SELECT p.parent_session_id FROM line JOIN sessions p ON p.session_id = line.session_id
              WHERE p.parent_session_id IS NOT NULL)
      SELECT 1 FROM line JOIN runs r ON r.session_id = line.session_id WHERE
        CASE WHEN json_valid(r.contract_json) THEN r.contract_json ->> '$.privacy.local_only' END IS NOT 0
        OR (SELECT count(*) IS NOT max(v.run_seq) FROM stream_events v WHERE v.run_id = r.run_id)
        OR EXISTS (SELECT 1 FROM stream_events v WHERE v.run_id = r.run_id AND v.event_type = 'status' AND CASE
             WHEN json_valid(v.payload_json) THEN v.payload_json ->> '$.payload.phase' IS 'setup'
                                              AND v.payload_json ->> '$.payload.is_local' IS NOT 0
             ELSE TRUE END)
        OR (SELECT min(v.run_seq) FROM stream_events v WHERE v.run_id = r.run_id AND v.event_type = 'status' AND CASE
              WHEN json_valid(v.payload_json) THEN v.payload_json ->> '$.payload.phase' IS 'request' END)
           < coalesce((SELECT min(v.run_seq) FROM stream_events v WHERE v.run_id = r.run_id AND v.event_type = 'status'
              AND CASE WHEN json_valid(v.payload_json) THEN v.payload_json ->> '$.payload.phase' IS 'setup' END), 9e18)
        OR (EXISTS (SELECT 1 FROM session_entries e WHERE e.session_id = r.session_id AND e.run_id = r.run_id AND e.role = 'assistant')
            AND NOT EXISTS (SELECT 1 FROM stream_events v WHERE v.run_id = r.run_id AND v.event_type = 'status'
              AND CASE WHEN json_valid(v.payload_json) THEN v.payload_json ->> '$.payload.phase' IS 'setup' END)))";

/// Where to look.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope<'a> {
    Project(&'a str),
    /// Every project of this machine. Only for the person who sits in front of it.
    Everything,
}

/// A question to the past conversations.
#[derive(Debug, Clone, Copy)]
pub struct EntrySearch<'a> {
    pub scope: Scope<'a>,
    /// Only this conversation.
    pub session_id: Option<&'a str>,
    /// Every conversation but this one.
    pub except_session: Option<&'a str>,
    /// Only what may go to a model on another computer (`MAY_LEAVE`).
    pub may_leave: bool,
    /// The question as it was typed.
    pub query: &'a str,
    /// The words of the question.
    pub words: &'a [Word],
    /// Only what these roles said. Empty for all of them.
    pub roles: &'a [SessionRole],
    pub git_branch: Option<&'a str>,
    /// From this moment on, and before that one.
    pub since: Option<&'a str>,
    pub until: Option<&'a str>,
    /// Only conversations with a run that ended like this.
    pub outcome: Option<TerminalState>,
    pub limit: u32,
    pub cursor: Option<&'a str>,
}

/// The same entry in another conversation: a fork takes the turns before it along.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntryCopy {
    pub entry_id: String,
    pub session_id: String,
}

/// One hit: a place in a conversation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EntryHit {
    pub entry_id: String,
    pub session_id: String,
    pub project_id: String,
    pub git_branch: Option<String>,
    /// Where the conversation was held. In one of a schedule (`cron`) no person says anything, whatever the role is.
    pub surface: Surface,
    pub turn_index: i64,
    /// Who said it. What a tool or a file wrote is never the word of the person.
    pub role: String,
    pub created_at: String,
    /// The passage in the original text, and its characters there. Empty when the text is gone.
    pub passage: String,
    pub start: usize,
    pub end: usize,
    pub score: ScoreParts,
    /// The same entry in other conversations that the question covers, the oldest first. The hit itself is the first one.
    pub also_in: Vec<EntryCopy>,
}

/// One page of hits, the best first.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EntryPage {
    pub items: Vec<EntryHit>,
    pub next_cursor: Option<String>,
}

/// An entry with its place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EntryPlace {
    pub entry_id: String,
    pub session_id: String,
    pub project_id: String,
    pub surface: Surface,
    pub turn_index: i64,
    pub role: String,
    pub content_sha256: String,
    pub created_at: String,
}

/// One entry of the scope. One outside of it, or with `may_leave` one that stays on this computer, is as unknown as one that never was.
pub fn place(
    ledger: &Ledger,
    scope: Scope<'_>,
    entry_id: &str,
    may_leave: bool,
) -> Result<EntryPlace> {
    let only = if may_leave { MAY_LEAVE } else { "TRUE" };
    let found = ledger.read(|connection| {
        let sql = format!(
            "SELECT e.entry_id, e.session_id, {PROJECT}, e.turn_index, e.role, e.content_sha256, e.created_at, s.surface
             FROM session_entries e JOIN sessions s ON s.session_id = e.session_id
                                    JOIN session_fts f ON f.rowid = {SEARCH_ROW}
             WHERE e.entry_id = ?1 AND {only}"
        );
        Ok(connection
            .query_row(&sql, [entry_id], |row| {
                Ok(EntryPlace {
                    entry_id: row.get(0)?,
                    session_id: row.get(1)?,
                    project_id: row.get(2)?,
                    surface: surface_of(row, 7)?,
                    turn_index: row.get(3)?,
                    role: row.get(4)?,
                    content_sha256: row.get(5)?,
                    created_at: row.get(6)?,
                })
            })
            .optional()?)
    })?;
    found
        .filter(|it| matches!(scope, Scope::Everything) || scope == Scope::Project(&it.project_id))
        .ok_or_else(|| LedgerError::NotFound(format!("entry {entry_id}")))
}

struct Found {
    entry_id: String,
    session_id: String,
    project_id: String,
    git_branch: Option<String>,
    surface: Surface,
    turn_index: i64,
    role: String,
    content_sha256: String,
    created_at: String,
    /// The row of the index.
    place: i64,
    copies: Vec<EntryCopy>,
}

/// Answers a question. `text_of_entry` reads the original text by project and digest, for the hits of the page.
pub fn search(
    ledger: &Ledger,
    asked: &EntrySearch<'_>,
    text_of_entry: impl Fn(&str, &str) -> Option<String>,
) -> Result<EntryPage> {
    search_shown(ledger, asked, text_of_entry, |text| {
        text.as_bytes().to_vec()
    })
}

/// The same, with passages that show of an entry only what `shown` leaves of its whole text (see `passage_shown`).
pub fn search_shown(
    ledger: &Ledger,
    asked: &EntrySearch<'_>,
    text_of_entry: impl Fn(&str, &str) -> Option<String>,
    shown: impl Fn(&str) -> Vec<u8>,
) -> Result<EntryPage> {
    check(asked)?;
    let question = Question::new(asked.query, asked.words);
    if question.is_empty() {
        return Err(refused(
            "/query",
            "the search needs at least one word".into(),
        ));
    }
    let after = asked.cursor.map(Place::read).transpose()?;
    let limit = asked.limit as usize;
    let conversations = Conversations {
        asked,
        question: &question,
    };
    // Everything up to the end of the page, and one more to know whether there is another page.
    let enough = after.as_ref().map_or(0, |place| place.position) + limit + 1;
    let (page, next_cursor) = ledger.read(|connection| {
        let mut all = conversations.ranked(connection, enough)?;
        let start = after.map_or(0, |place| place.start_in(&all)).min(all.len());
        let mut page = all.split_off(start);
        let has_more = page.len() > limit;
        page.truncate(limit);
        let last = page.last().filter(|_| has_more);
        let cursor = last.map(|(_, _, found)| {
            Place {
                position: start + limit,
                entry_id: found.entry_id.clone(),
            }
            .written()
        });
        Ok((page, cursor))
    })?;
    let wanted = question.wanted();
    let items = page
        .into_iter()
        .map(|(step, mut score, found)| {
            let text = text_of_entry(&found.project_id, &found.content_sha256).unwrap_or_default();
            let passage = passage_shown(&text, &shown(&text), &wanted);
            if step == Step::Forms && !text.is_empty() {
                // The index has folded words only. A person reads the ones that were written.
                score.reason = question.forms_reason(&[&text]);
            }
            EntryHit {
                entry_id: found.entry_id,
                session_id: found.session_id,
                project_id: found.project_id,
                git_branch: found.git_branch,
                surface: found.surface,
                turn_index: found.turn_index,
                role: found.role,
                created_at: found.created_at,
                passage: passage.text,
                start: passage.start,
                end: passage.end,
                score,
                also_in: found.copies,
            }
        })
        .collect();
    Ok(EntryPage { items, next_cursor })
}

fn refused(path: &str, message: String) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message,
    }
}

fn check(asked: &EntrySearch<'_>) -> Result<()> {
    if !(1..=MAX_HITS).contains(&asked.limit) {
        return Err(refused(
            "/limit",
            format!("a page has one to {MAX_HITS} hits"),
        ));
    }
    Ok(())
}

/// Where a page ended: how many hits came before the next one, and the last of them. When new entries moved the hits, the
/// last one still tells where to go on.
struct Place {
    position: usize,
    entry_id: String,
}

impl Place {
    fn read(cursor: &str) -> Result<Self> {
        cursor
            .split_once(':')
            .and_then(|(position, entry_id)| {
                let position = position.parse().ok().filter(|it| *it <= MAX_POSITION)?;
                Some(Self {
                    position,
                    entry_id: entry_id.to_owned(),
                })
            })
            .ok_or_else(|| refused("/cursor", "this is not a cursor of this search".into()))
    }

    fn written(&self) -> String {
        format!("{}:{}", self.position, self.entry_id)
    }

    fn start_in(&self, all: &[(Step, ScoreParts, Found)]) -> usize {
        all.iter()
            .position(|(_, _, found)| found.entry_id == self.entry_id)
            .map_or(self.position, |index| index + 1)
    }
}

/// More than all steps together can find.
const MAX_POSITION: usize = 4 * CANDIDATES as usize;

struct Conversations<'a> {
    asked: &'a EntrySearch<'a>,
    question: &'a Question<'a>,
}

impl Conversations<'_> {
    /// The best hits in order, at least `enough` of them when there are so many.
    fn ranked(
        &self,
        connection: &Connection,
        enough: usize,
    ) -> Result<Vec<(Step, ScoreParts, Found)>> {
        let mut hits: Vec<(Step, ScoreParts, Found)> = Vec::new();
        for step in [Step::Words, Step::Forms, Step::Some] {
            let is_enough = match step {
                Step::Some => !hits.is_empty(),
                _ => hits.len() >= enough,
            };
            if is_enough {
                break;
            }
            let Some(expression) = self.question.expression(step) else {
                continue;
            };
            let mut found = self.scored(connection, step, &expression)?;
            found.retain(|(_, _, one)| hits.iter().all(|(_, _, hit)| hit.entry_id != one.entry_id));
            hits.extend(found);
        }
        Ok(hits)
    }

    fn scored(
        &self,
        connection: &Connection,
        step: Step,
        expression: &str,
    ) -> Result<Vec<(Step, ScoreParts, Found)>> {
        let mut texts = connection
            .prepare_cached("SELECT body, exact_terms FROM session_fts WHERE rowid = ?1")?;
        let mut hits = Vec::new();
        for found in self.matching(connection, step, expression)? {
            let (body, exact): (String, String) =
                texts.query_row([found.place], |row| Ok((row.get(0)?, row.get(1)?)))?;
            let text = Candidate {
                exact: &exact,
                folded: &[(&body, 1.0)],
                parts: &[&body],
            };
            if let Some(score) = self.question.score(&text, step) {
                hits.push((step, score, found));
            }
        }
        hits.sort_by(|(_, a, one), (_, b, other)| {
            b.fused
                .partial_cmp(&a.fused)
                .unwrap_or(Ordering::Equal)
                .then_with(|| other.created_at.cmp(&one.created_at))
                .then_with(|| one.entry_id.cmp(&other.entry_id))
        });
        Ok(hits)
    }

    /// The entries with the words, each once: a fork copies the turns before it, and of the copies the first one is taken. When there
    /// are too many, the most promising ones: with the words as typed, with more of the words, the shorter and the newer ones.
    fn matching(
        &self,
        connection: &Connection,
        step: Step,
        expression: &str,
    ) -> Result<Vec<Found>> {
        let mut given: Vec<Sql> = vec![Sql::Text(expression.to_owned())];
        let exact = self.question.exact_order("f.exact_terms", 2);
        given.extend(self.question.exact.iter().cloned().map(Sql::Text));
        let words = if step == Step::Words {
            // All of them are in each of these entries.
            NO_ORDER.to_owned()
        } else {
            let first = given.len() + 1;
            let plain = self.question.plain();
            given.extend(plain.map(|word| Sql::Text(word.to_owned())));
            self.question.plain_order("f.body", first)
        };
        let only = self.only(&mut given)?;
        // Each conversation is asked about once, however many of its entries have the words.
        let leaves = if self.asked.may_leave {
            format!(
                "session_id IN (SELECT s.session_id FROM (SELECT DISTINCT session_id FROM found) s WHERE {MAY_LEAVE})"
            )
        } else {
            "TRUE".to_owned()
        };
        let sql = format!(
            "WITH found AS MATERIALIZED (
               SELECT e.entry_id, e.session_id, {PROJECT} AS project_id, s.git_branch, e.turn_index, e.role, e.content_sha256,
                      e.created_at, length(f.body) AS size, f.rowid AS place, {exact} AS typed, {words} AS words,
                      e.rowid AS written, s.surface
               FROM session_fts f JOIN session_entries e ON e.entry_id = f.entry_id
                                  JOIN sessions s ON s.session_id = e.session_id
               WHERE session_fts MATCH ?1 AND {only})
             SELECT entry_id, session_id, project_id, git_branch, turn_index, role, content_sha256, created_at, place,
                    surface, json_group_array(json_array(written, entry_id, session_id)), min(written)
             FROM found WHERE {leaves} GROUP BY project_id, content_sha256, turn_index, role, created_at
             ORDER BY typed DESC, words DESC, size, created_at DESC, entry_id LIMIT {CANDIDATES}"
        );
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(given), |row| {
            Ok((found_of(row)?, row.get::<_, String>(10)?))
        })?;
        rows.map(|row| {
            let (mut found, group) = row?;
            found.copies = copies_of(&group)?;
            Ok(found)
        })
        .collect()
    }

    /// The conditions of the question as SQL, with their values added to `given`.
    fn only(&self, given: &mut Vec<Sql>) -> Result<String> {
        let asked = self.asked;
        // The trials of the harness are conversations as well, and nobody said anything in them.
        let mut only = vec!["s.surface <> 'eval'".to_owned()];
        let mut add = |term: &str, value: &str| {
            given.push(Sql::Text(value.to_owned()));
            only.push(term.replace('?', &format!("?{}", given.len())));
        };
        if let Scope::Project(project) = asked.scope {
            add(&format!("{PROJECT} = ?"), project);
        }
        if let Some(session) = asked.session_id {
            add("e.session_id = ?", session);
        }
        if let Some(session) = asked.except_session {
            add("e.session_id <> ?", session);
        }
        if let Some(branch) = asked.git_branch {
            add("s.git_branch = ?", branch);
        }
        if let Some(since) = asked.since {
            add("e.created_at >= ?", &utc_input("/since", since)?);
        }
        if let Some(until) = asked.until {
            add("e.created_at < ?", &utc_input("/until", until)?);
        }
        if let Some(outcome) = asked.outcome {
            add(
                "EXISTS (SELECT 1 FROM runs r WHERE r.session_id = e.session_id AND r.state = ?)",
                &text_of(&outcome)?,
            );
        }
        if !asked.roles.is_empty() {
            let roles = serde_json::to_string(asked.roles)
                .map_err(|error| LedgerError::Internal(error.to_string()))?;
            add("e.role IN (SELECT value FROM json_each(?))", &roles);
        }
        Ok(only.join(" AND "))
    }
}

fn found_of(row: &Row<'_>) -> rusqlite::Result<Found> {
    Ok(Found {
        entry_id: row.get(0)?,
        session_id: row.get(1)?,
        project_id: row.get(2)?,
        git_branch: row.get(3)?,
        turn_index: row.get(4)?,
        role: row.get(5)?,
        content_sha256: row.get(6)?,
        created_at: row.get(7)?,
        place: row.get(8)?,
        surface: surface_of(row, 9)?,
        copies: Vec::new(),
    })
}

fn surface_of(row: &Row<'_>, column: usize) -> rusqlite::Result<Surface> {
    let text: String = row.get(column)?;
    enum_of(&text).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error))
    })
}

/// The copies of a group, without its first member, which is the hit.
fn copies_of(group: &str) -> Result<Vec<EntryCopy>> {
    let mut all: Vec<(i64, String, String)> =
        serde_json::from_str(group).map_err(|error| LedgerError::Internal(error.to_string()))?;
    all.sort_unstable();
    let copies = all.into_iter().skip(1).take(MAX_COPIES);
    Ok(copies
        .map(|(_, entry_id, session_id)| EntryCopy {
            entry_id,
            session_id,
        })
        .collect())
}
