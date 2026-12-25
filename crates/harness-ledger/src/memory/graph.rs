//! The notes of one project with what connects them, as the galaxy of the Studio draws them (plan Appendix C, "Memory & Galaxy").
//! A line is something that a file says of another note, or that both answer one question. Nothing is guessed from words that look alike.

use super::{Layer, enum_of, from_stored};
use crate::codec::to_json;
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// More notes than that are no picture any more.
pub const MOST_NODES: u32 = 2_000;
/// An answer of the kernel has at most 4 MiB, and the lines need room too.
const MOST_BYTES: usize = 2 << 20;
/// A note can name many others. What is above that number is left out, the oldest notes first.
const MOST_EDGES: usize = 10_000;

/// A note without its text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GraphNode {
    pub note_id: String,
    pub rel_path: String,
    pub title: String,
    pub layer: Layer,
    pub about: Option<String>,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub ai_visible: bool,
    pub probation: bool,
    pub valid_to: Option<String>,
    pub updated_at: String,
}

/// Why two notes belong together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    /// The first one was made from the second one.
    MadeFrom,
    /// The first one corrects the second one.
    Corrects,
    /// Both answer the same question, and nobody has said which one is right.
    SameQuestion,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub kind: EdgeKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NoteGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// Notes and lines of the project that had no room.
    pub left_out: i64,
    pub edges_left_out: i64,
}

/// What one row says of other notes.
struct Said {
    note_id: String,
    corrects: Vec<String>,
    made_from: Vec<String>,
    question: Option<String>,
}

/// The pinned notes of a project first and then the newest ones, with the lines between those that are shown.
pub fn graph(ledger: &Ledger, project_id: &str, limit: u32) -> Result<NoteGraph> {
    if !(1..=MOST_NODES).contains(&limit) {
        return Err(LedgerError::ContractRule {
            path: "/limit".into(),
            message: format!("a galaxy has one to {MOST_NODES} notes"),
        });
    }
    ledger.read(|connection| {
        let all: i64 = connection.query_row(
            "SELECT count(*) FROM memory_notes WHERE project_id = ?1",
            [project_id],
            |row| row.get(0),
        )?;
        let (nodes, said) = notes(connection, project_id, limit)?;
        let mut edges = edges(&said);
        let found = edges.len();
        edges.truncate(MOST_EDGES);
        Ok(NoteGraph {
            left_out: all - count(nodes.len())?,
            edges_left_out: count(found - edges.len())?,
            nodes,
            edges,
        })
    })
}

fn count(length: usize) -> Result<i64> {
    i64::try_from(length).map_err(|_| LedgerError::Internal("too many notes".into()))
}

fn notes(
    connection: &Connection,
    project: &str,
    limit: u32,
) -> Result<(Vec<GraphNode>, Vec<Said>)> {
    let mut statement = connection.prepare(
        "SELECT note_id, rel_path, title, about, pinned, ai_visible, probation, valid_to, updated_at, layer, tags_json,
                replaces_json, derived_json, about_key
         FROM memory_notes WHERE project_id = ?1 ORDER BY pinned DESC, updated_at DESC, note_id LIMIT ?2",
    )?;
    let mut rows = statement.query(params![project, limit])?;
    let (mut nodes, mut said, mut bytes) = (Vec::new(), Vec::new(), 0);
    while let Some(row) = rows.next()? {
        let text = |place: usize| row.get::<_, String>(place);
        let node = GraphNode {
            note_id: text(0)?,
            rel_path: text(1)?,
            title: text(2)?,
            about: row.get(3)?,
            pinned: row.get(4)?,
            ai_visible: row.get(5)?,
            probation: row.get(6)?,
            valid_to: row.get(7)?,
            updated_at: text(8)?,
            layer: enum_of(&text(9)?)?,
            tags: from_stored(&text(10)?)?,
        };
        bytes += to_json(&node)?.to_string().len();
        if bytes > MOST_BYTES {
            break;
        }
        said.push(Said {
            note_id: node.note_id.clone(),
            corrects: from_stored(&text(11)?)?,
            made_from: from_stored(&text(12)?)?,
            question: row.get(13)?,
        });
        nodes.push(node);
    }
    Ok((nodes, said))
}

/// The lines between the notes that are there, each one once.
fn edges(said: &[Said]) -> Vec<GraphEdge> {
    let shown: HashSet<&str> = said.iter().map(|note| note.note_id.as_str()).collect();
    let mut found = BTreeSet::new();
    let mut answers: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut corrected = HashSet::new();
    for note in said {
        let named = [
            (EdgeKind::Corrects, &note.corrects),
            (EdgeKind::MadeFrom, &note.made_from),
        ];
        for (kind, others) in named {
            for other in others.iter().filter(|other| shown.contains(other.as_str())) {
                if kind == EdgeKind::Corrects {
                    corrected.insert(other.as_str());
                }
                found.insert(GraphEdge {
                    from: note.note_id.clone(),
                    to: other.clone(),
                    kind,
                });
            }
        }
        if let Some(question) = &note.question {
            answers.entry(question).or_default().push(&note.note_id);
        }
    }
    // One line from each answer to the next, so a hundred answers are no knot. An answer that was corrected is no conflict.
    for same in answers.values_mut() {
        same.retain(|note| !corrected.contains(note));
        same.sort_unstable();
        for pair in same.windows(2) {
            found.insert(GraphEdge {
                from: pair[0].to_owned(),
                to: pair[1].to_owned(),
                kind: EdgeKind::SameQuestion,
            });
        }
    }
    found.into_iter().collect()
}
