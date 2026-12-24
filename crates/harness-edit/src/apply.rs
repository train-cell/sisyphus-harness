//! Reading lines with their anchors, and making one edit of several parts against one version of a file.

use crate::anchor::Anchors;
use crate::change::{Change, in_order, trimmed, written};
use crate::error::{Code, EditError, Result};
use crate::text::{Text, digest, new_lines};
use crate::{diff, patch, replace};
use serde::{Deserialize, Serialize};

/// Lines before and after a change whose anchors go back with the answer.
const NEAR: usize = 2;
/// The answer names at most so many lines. The others can be read.
const MOST_SHOWN: usize = 80;

/// One part of an edit. An anchor is what `read` gave for a line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Edit {
    /// The lines from `from` to `to`, both included, become `text`. Without `to` it is one line.
    Replace {
        from: String,
        #[serde(default)]
        to: Option<String>,
        text: String,
    },
    /// New lines after a line. `start` puts them before the first line.
    InsertAfter { at: String, text: String },
    /// New lines before a line. `end` puts them after the last line.
    InsertBefore { at: String, text: String },
    Delete {
        from: String,
        #[serde(default)]
        to: Option<String>,
    },
    /// Exact old text in place of anchors. It has to stand in the file `times` times, once when nothing is said.
    ReplaceText {
        old: String,
        new: String,
        #[serde(default)]
        times: Option<usize>,
    },
    /// A patch in the unified form, for this file only.
    Patch { patch: String },
}

/// A line with its anchor, as it is shown to the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    /// From 1.
    pub line: usize,
    pub anchor: String,
    pub text: String,
}

/// Some lines of a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Lines {
    /// The version of the file. An edit names it.
    pub sha256: String,
    /// All lines of the file.
    pub count: usize,
    pub lines: Vec<Shown>,
    /// False when the file has other bytes than UTF-8. Then the text shows a sign for each of them.
    pub is_utf8: bool,
}

/// What an edit made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied {
    pub bytes: Vec<u8>,
    /// The new version of the file, for the next edit.
    pub sha256: String,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
    /// The changed lines and their neighbours with their new anchors. The anchors of all other lines stay as they were, except
    /// those that name an occurrence (`x.2@1a2b`).
    pub near: Vec<Shown>,
    /// What was done in another way than it was asked for.
    pub remarks: Vec<String>,
}

fn shown(text: &Text<'_>, anchors: &Anchors, at: usize) -> Shown {
    Shown {
        line: at + 1,
        anchor: anchors.name(at).to_owned(),
        text: String::from_utf8_lossy(text.content(at)).into_owned(),
    }
}

/// `most` lines from line `first` on, counted from 1.
pub fn read(bytes: &[u8], first: usize, most: usize) -> Result<Lines> {
    let text = Text::read(bytes)?;
    let sha256 = digest(bytes);
    let anchors = Anchors::of(&text, &sha256);
    let count = text.lines.len();
    let from = first.max(1) - 1;
    Ok(Lines {
        lines: (from..count)
            .take(most)
            .map(|at| shown(&text, &anchors, at))
            .collect(),
        sha256,
        count,
        is_utf8: text.is_utf8,
    })
}

/// Makes all parts of an edit, or none. `base` is the version that the edit was made for.
pub fn apply(bytes: &[u8], base: &str, edits: &[Edit]) -> Result<Applied> {
    let text = Text::read(bytes)?;
    let before = digest(bytes);
    let anchors = Anchors::of(&text, &before);
    if before != base {
        return Err(stale(&anchors, edits));
    }
    if edits.is_empty() {
        return Err(EditError::new(Code::Invalid, "the edit has no part"));
    }
    let mut plan = Plan {
        text: &text,
        anchors: &anchors,
        changes: Vec::new(),
        remarks: Vec::new(),
        ends_with_newline: None,
    };
    for (part, edit) in edits.iter().enumerate() {
        plan.add(part, edit)
            .map_err(|error| in_part(edits, part, error))?;
    }
    let Plan {
        changes,
        remarks,
        ends_with_newline,
        ..
    } = plan;
    let changes = in_order(changes)?;
    if !text.is_utf8
        && changes
            .iter()
            .flat_map(|c| &c.new)
            .any(|line| !line.is_ascii())
    {
        return Err(EditError::new(
            Code::Encoding,
            "the file is not UTF-8, so only plain ASCII text can be put into it without damage",
        ));
    }
    // Lines that are the same before and after are no part of the change: they keep their bytes, and the diff does not name them. A part
    // that changes nothing does no harm beside others.
    let small: Vec<Change> = changes
        .iter()
        .map(|change| trimmed(&text, change))
        .filter(|change| change.from < change.to || !change.new.is_empty())
        .collect();
    let after = written(
        &text,
        &small,
        ends_with_newline.unwrap_or_else(|| text.ends_with_newline()),
    );
    if after == bytes {
        return Err(EditError::new(
            Code::Invalid,
            "the edit changes nothing: the file has this text already",
        ));
    }
    let sha256 = digest(&after);
    Ok(Applied {
        diff: diff::unified(&text, &small),
        added: small.iter().map(|change| change.new.len()).sum(),
        removed: small.iter().map(|change| change.to - change.from).sum(),
        near: near(&after, &sha256, &small)?,
        bytes: after,
        sha256,
        remarks,
    })
}

struct Plan<'a> {
    text: &'a Text<'a>,
    anchors: &'a Anchors,
    changes: Vec<Change>,
    remarks: Vec<String>,
    ends_with_newline: Option<bool>,
}

impl Plan<'_> {
    fn add(&mut self, part: usize, edit: &Edit) -> Result<()> {
        let count = self.text.lines.len();
        let mut put = |from: usize, to: usize, new: Vec<Vec<u8>>| {
            self.changes.push(Change {
                from,
                to,
                new,
                part,
            });
        };
        match edit {
            Edit::Replace { from, to, text } => {
                if text.is_empty() {
                    return Err(EditError::new(
                        Code::Invalid,
                        "the new text is empty: use delete, or \"\\n\" for one empty line",
                    ));
                }
                let (from, to) = range(self.anchors, from, to.as_deref())?;
                put(from, to, new_lines(text));
            }
            Edit::Delete { from, to } => {
                let (from, to) = range(self.anchors, from, to.as_deref())?;
                put(from, to, Vec::new());
            }
            Edit::InsertAfter { at, text } | Edit::InsertBefore { at, text } => {
                if text.is_empty() {
                    return Err(EditError::new(Code::Invalid, "there is no text to put in"));
                }
                let is_after = matches!(edit, Edit::InsertAfter { .. });
                let place = match (at.trim(), is_after) {
                    ("start", true) => 0,
                    ("end", false) => count,
                    (at, true) => self.anchors.find(at)? + 1,
                    (at, false) => self.anchors.find(at)?,
                };
                put(place, place, new_lines(text));
            }
            Edit::ReplaceText { old, new, times } => {
                let found = replace::changes(self.text, old, new, times.unwrap_or(1), part)?;
                self.changes.extend(found);
            }
            Edit::Patch { patch } => {
                let done = patch::changes(self.text, patch, part)?;
                self.changes.extend(done.changes);
                self.remarks.extend(done.remarks);
                self.ends_with_newline = done.ends_with_newline.or(self.ends_with_newline);
            }
        }
        Ok(())
    }
}

/// The lines from one anchor to another one, both included.
fn range(anchors: &Anchors, from: &str, to: Option<&str>) -> Result<(usize, usize)> {
    let first = anchors.find(from)?;
    let last = to.map_or(Ok(first), |to| anchors.find(to))?;
    if last < first {
        return Err(EditError::new(
            Code::Invalid,
            format!("line {} comes after line {}", first + 1, last + 1),
        ));
    }
    Ok((first, last + 1))
}

fn in_part(edits: &[Edit], part: usize, error: EditError) -> EditError {
    if edits.len() == 1 {
        return error;
    }
    EditError::new(
        error.code,
        format!("part {} of {}: {}", part + 1, edits.len(), error.message),
    )
}

/// The file was changed since it was read. It helps to know which of the lines are still there.
fn stale(anchors: &Anchors, edits: &[Edit]) -> EditError {
    let named = edits.iter().flat_map(|edit| match edit {
        Edit::Replace { from, to, .. } | Edit::Delete { from, to } => {
            vec![Some(from), to.as_ref()]
        }
        Edit::InsertAfter { at, .. } | Edit::InsertBefore { at, .. } => vec![Some(at)],
        Edit::ReplaceText { .. } | Edit::Patch { .. } => Vec::new(),
    });
    let named: Vec<&String> = named.flatten().collect();
    let there = named.iter().filter(|at| anchors.find(at).is_ok()).count();
    let anchors = if named.is_empty() {
        String::new()
    } else {
        format!(
            " {there} of the {} named lines are still there.",
            named.len()
        )
    };
    EditError::new(
        Code::StaleBase,
        format!(
            "the file was changed since it was read, so nothing was written.{anchors} Read it again"
        ),
    )
}

/// The lines around the changes, in the new file.
fn near(after: &[u8], sha256: &str, changes: &[Change]) -> Result<Vec<Shown>> {
    let text = Text::read(after)?;
    let anchors = Anchors::of(&text, sha256);
    let mut wanted: Vec<usize> = Vec::new();
    let mut moved = 0_isize;
    for change in changes {
        let from = change.from.saturating_add_signed(moved);
        let to = from + change.new.len();
        wanted.extend(from.saturating_sub(NEAR)..(to + NEAR).min(text.lines.len()));
        moved += change.new.len().cast_signed() - (change.to - change.from).cast_signed();
    }
    wanted.sort_unstable();
    wanted.dedup();
    wanted.truncate(MOST_SHOWN);
    Ok(wanted
        .into_iter()
        .map(|at| shown(&text, &anchors, at))
        .collect())
}
