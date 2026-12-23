//! What follows for each note of a project from the decisions and from the other notes: whether it waits, when it ends, why, and
//! which note took its place. This is worked out anew after each change, from the notes as their files say it. So one written
//! file is enough for a correction, and taking a decision or a file back also takes back what followed from it.

use super::Layer;
use crate::codec::{enum_of, from_stored};
use crate::error::Result;
use rusqlite::{Transaction, params};
use std::collections::{BTreeSet, HashMap, HashSet};

struct Note {
    id: String,
    layer: Layer,
    is_held: bool,
    valid_from: String,
    file_end: Option<(String, Option<String>)>,
    replaces: Vec<String>,
    derived_from: Vec<String>,
    decision: Option<Decision>,
    rejected_reason: Option<String>,
    before: Standing,
}

struct Decision {
    is_yes: bool,
    at: String,
}

/// The four columns that follow.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct Standing {
    waits: bool,
    ends: Option<String>,
    reason: Option<String>,
    replaced_by: Option<String>,
}

impl Note {
    fn is_confirmed(&self) -> bool {
        self.decision
            .as_ref()
            .is_some_and(|decision| decision.is_yes)
    }

    fn is_rejected(&self) -> bool {
        self.decision
            .as_ref()
            .is_some_and(|decision| !decision.is_yes)
    }

    fn waits(&self) -> bool {
        self.decision.is_none() && (self.is_held || self.layer.needs_confirmation())
    }

    /// Whether this note may end `other`. What nobody confirmed never ends a confirmed claim.
    fn may_replace(&self, other: &Self) -> bool {
        self.is_confirmed() || (!self.waits() && !self.is_rejected() && !other.is_confirmed())
    }

    /// What holds for the note alone.
    fn alone(&self) -> Standing {
        let (ends, reason) = match (&self.decision, &self.file_end) {
            // The file may give the words of the person. Without them the index has its own.
            (Some(Decision { is_yes: false, at }), file) => {
                let written = file.as_ref().and_then(|(_, reason)| reason.clone());
                let reason = written.or_else(|| self.rejected_reason.clone());
                (
                    Some(at.clone()),
                    Some(reason.unwrap_or_else(|| "rejected".into())),
                )
            }
            (_, Some((at, reason))) => (Some(at.clone()), reason.clone()),
            (_, None) => (None, None),
        };
        Standing {
            waits: self.waits(),
            ends,
            reason,
            replaced_by: None,
        }
    }
}

/// Writes what follows for every note of the project. A row that says the same as before is not touched.
pub(super) fn settle(tx: &Transaction<'_>, project_id: &str, now: &str) -> Result<()> {
    let notes = read(tx, project_id)?;
    let by_id: HashMap<&str, &Note> = notes.iter().map(|note| (note.id.as_str(), note)).collect();
    let mut standing: HashMap<&str, Standing> = notes
        .iter()
        .map(|note| (note.id.as_str(), note.alone()))
        .collect();
    // Every claim that turned out wrong, with the moment from which it no longer holds.
    let mut wrong: HashMap<&str, &str> = HashMap::new();

    // The newest correction speaks first. So of two notes that replace each other the newer one stays.
    let mut newest: Vec<&Note> = notes
        .iter()
        .filter(|note| !note.replaces.is_empty())
        .collect();
    newest.sort_by(|a, b| (&b.valid_from, &b.id).cmp(&(&a.valid_from, &a.id)));
    for note in newest {
        if wrong.contains_key(note.id.as_str()) {
            continue;
        }
        for (other, from) in replaced_by(note, &by_id) {
            earlier(&mut wrong, other, from);
            end(
                &mut standing,
                other,
                from,
                "a newer note corrects it",
                Some(&note.id),
            );
        }
    }
    for note in &notes {
        if let Some(Decision { is_yes: false, at }) = &note.decision {
            earlier(&mut wrong, &note.id, at);
        }
    }

    // What was made from a wrong claim ends with it, and so does what was made from that. The earliest end goes first, so a note
    // with several sources, or with a correction of its own that is only planned, ends with the first of them.
    let mut made_from: HashMap<&str, Vec<&str>> = HashMap::new();
    for note in &notes {
        for source in &note.derived_from {
            made_from.entry(source).or_default().push(&note.id);
        }
    }
    let mut done: HashSet<&str> = HashSet::new();
    let mut open: BTreeSet<(&str, &str)> = wrong.iter().map(|(id, at)| (*at, *id)).collect();
    while let Some((at, source)) = open.pop_first() {
        if !done.insert(source) {
            continue;
        }
        for id in made_from.get(source).into_iter().flatten() {
            if !done.contains(id) {
                open.insert((at, id));
                end(
                    &mut standing,
                    id,
                    at,
                    "it was made from a claim that no longer holds",
                    None,
                );
            }
        }
    }
    write(tx, &notes, &standing, now)
}

/// Remembers from when a claim is wrong. The earliest moment counts, whoever is asked first.
fn earlier<'a>(wrong: &mut HashMap<&'a str, &'a str>, id: &'a str, at: &'a str) {
    let from = wrong.entry(id).or_insert(at);
    *from = at.min(*from);
}

/// Ends a note at a moment, unless it ends before that anyway.
fn end(
    standing: &mut HashMap<&str, Standing>,
    id: &str,
    at: &str,
    reason: &str,
    replaced_by: Option<&str>,
) {
    let Some(standing) = standing.get_mut(id) else {
        return;
    };
    if standing.ends.as_ref().is_none_or(|own| own.as_str() > at) {
        standing.ends = Some(at.to_owned());
        standing.reason = Some(reason.to_owned());
        standing.replaced_by = replaced_by.map(str::to_owned);
    }
}

/// The notes that a correction ends, each with the moment: the ones that it names, the ones that those had corrected before, and so
/// on. A correction that is itself corrected from a later day on still ends its own ones from its own day on. Otherwise the first
/// claim would hold again until then.
fn replaced_by<'a>(note: &'a Note, by_id: &HashMap<&str, &'a Note>) -> HashMap<&'a str, &'a str> {
    let mut found = HashMap::new();
    let mut open = vec![note];
    while let Some(correction) = open.pop() {
        for id in &correction.replaces {
            let Some(other) = by_id.get(id.as_str()).filter(|other| other.id != note.id) else {
                continue;
            };
            if correction.may_replace(other) && note.may_replace(other) {
                if !found.contains_key(other.id.as_str()) {
                    open.push(other);
                }
                earlier(
                    &mut found,
                    &other.id,
                    correction.valid_from.as_str().min(&note.valid_from),
                );
            }
        }
    }
    found
}

fn read(tx: &Transaction<'_>, project_id: &str) -> Result<Vec<Note>> {
    let mut statement = tx.prepare_cached(
        "SELECT n.note_id, n.layer, n.is_held, n.valid_from, n.file_valid_to, n.file_reason, n.replaces_json, n.derived_json,
                n.rejected_reason, n.probation, n.valid_to, n.expired_reason, n.replaced_by, d.decision, d.decided_at
         FROM memory_notes n LEFT JOIN memory_decisions d ON d.decision_id =
           (SELECT max(decision_id) FROM memory_decisions
            WHERE project_id = n.project_id AND content_sha256 = n.content_sha256)
         WHERE n.project_id = ?1 ORDER BY n.note_id",
    )?;
    let mut rows = statement.query([project_id])?;
    let mut notes = Vec::new();
    while let Some(row) = rows.next()? {
        let decision: Option<String> = row.get(13)?;
        let file_end: Option<String> = row.get(4)?;
        let file_reason: Option<String> = row.get(5)?;
        let decided_at: Option<String> = row.get(14)?;
        notes.push(Note {
            id: row.get(0)?,
            layer: enum_of(&row.get::<_, String>(1)?)?,
            is_held: row.get(2)?,
            valid_from: row.get(3)?,
            file_end: file_end.map(|end| (end, file_reason)),
            replaces: from_stored(&row.get::<_, String>(6)?)?,
            derived_from: from_stored(&row.get::<_, String>(7)?)?,
            rejected_reason: row.get(8)?,
            before: Standing {
                waits: row.get(9)?,
                ends: row.get(10)?,
                reason: row.get(11)?,
                replaced_by: row.get(12)?,
            },
            decision: decision.zip(decided_at).map(|(decision, at)| Decision {
                is_yes: decision == "confirmed",
                at,
            }),
        });
    }
    Ok(notes)
}

fn write(
    tx: &Transaction<'_>,
    notes: &[Note],
    standing: &HashMap<&str, Standing>,
    now: &str,
) -> Result<()> {
    let mut statement = tx.prepare_cached(
        "UPDATE memory_notes SET probation = ?2, valid_to = ?3, expired_reason = ?4, replaced_by = ?5, updated_at = ?6
         WHERE note_id = ?1",
    )?;
    for note in notes {
        let Some(after) = standing.get(note.id.as_str()) else {
            continue;
        };
        if *after != note.before {
            statement.execute(params![
                note.id,
                after.waits,
                after.ends,
                after.reason,
                after.replaced_by,
                now
            ])?;
        }
    }
    Ok(())
}
