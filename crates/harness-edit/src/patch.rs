//! A patch in the unified form of `diff -u`. Every hunk has to stand in the file exactly, letter for letter. When it does not stand at
//! the line that it names, but at one other place only, it is used there, and the answer says so.

use crate::change::Change;
use crate::error::{Code, EditError, Result};
use crate::text::Text;

#[derive(Debug, Default)]
struct Hunk {
    /// The first old line that the header names, from 1. For a hunk without old lines, the line after which it goes.
    start: usize,
    lines: Vec<(Kind, Vec<u8>)>,
    /// What `\ No newline at end of file` says about the old and the new file.
    old_is_cut: bool,
    new_is_cut: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Kept,
    Old,
    New,
}

impl Hunk {
    fn old(&self) -> Vec<&[u8]> {
        let old = self.lines.iter().filter(|(kind, _)| *kind != Kind::New);
        old.map(|(_, line)| line.as_slice()).collect()
    }
}

/// What a patch does to the file.
#[derive(Debug)]
pub(crate) struct Patched {
    pub(crate) changes: Vec<Change>,
    pub(crate) remarks: Vec<String>,
    /// Whether the last line has an ending afterwards, when the patch says anything about it.
    pub(crate) ends_with_newline: Option<bool>,
}

fn invalid(message: impl Into<String>) -> EditError {
    EditError::new(Code::Invalid, message)
}

/// `@@ -3,4 +3,5 @@`. The numbers of lines are not needed: the lines themselves say how many there are.
fn start_of(header: &str) -> Option<usize> {
    let old = header.strip_prefix("@@ -")?.split_whitespace().next()?;
    let (start, _) = old.split_once(',').unwrap_or((old, ""));
    start.parse().ok()
}

fn hunks(patch: &str) -> Result<Vec<Hunk>> {
    let mut found: Vec<Hunk> = Vec::new();
    let mut files = 0;
    let body = patch.strip_suffix('\n').unwrap_or(patch);
    for (nth, line) in body.split('\n').enumerate() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.starts_with("@@") {
            let start = start_of(line).ok_or_else(|| {
                invalid(format!("line {} is no hunk header: {line:.80}", nth + 1))
            })?;
            found.push(Hunk {
                start,
                ..Hunk::default()
            });
            continue;
        }
        let Some(hunk) = found.last_mut() else {
            // `diff --git`, `index`, `---` and `+++` before the first hunk.
            files += usize::from(line.starts_with("+++ "));
            continue;
        };
        if line.starts_with("diff --git ") {
            return Err(invalid("a patch here is for one file"));
        }
        let (kind, content) = match line.as_bytes().split_first() {
            None => (Kind::Kept, &b""[..]),
            Some((b' ', rest)) => (Kind::Kept, rest),
            Some((b'-', rest)) => (Kind::Old, rest),
            Some((b'+', rest)) => (Kind::New, rest),
            Some((b'\\', _)) => {
                match hunk.lines.last() {
                    Some((Kind::Old, _)) => hunk.old_is_cut = true,
                    Some((Kind::New, _)) => hunk.new_is_cut = true,
                    Some((Kind::Kept, _)) => (hunk.old_is_cut, hunk.new_is_cut) = (true, true),
                    None => return Err(invalid("a hunk begins with a remark about its end")),
                }
                continue;
            }
            Some(_) => {
                return Err(invalid(format!(
                    "line {} of the patch begins with none of ' ', '-', '+' and '\\'",
                    nth + 1
                )));
            }
        };
        hunk.lines.push((kind, content.to_vec()));
    }
    if files > 1 {
        return Err(invalid("a patch here is for one file"));
    }
    if found.is_empty() {
        return Err(invalid(
            "the patch has no hunk (a line that begins with @@)",
        ));
    }
    Ok(found)
}

fn stands_at(text: &Text<'_>, at: usize, old: &[&[u8]]) -> bool {
    // The number of the line comes from the patch, so it can be anything.
    let end = at.saturating_add(old.len());
    text.lines.get(at..end).is_some_and(|lines| {
        lines
            .iter()
            .zip(old)
            .all(|(line, old)| line.content == *old)
    })
}

pub(crate) fn changes(text: &Text<'_>, patch: &str, part: usize) -> Result<Patched> {
    let mut done = Patched {
        changes: Vec::new(),
        remarks: Vec::new(),
        ends_with_newline: None,
    };
    for (nth, hunk) in hunks(patch)?.iter().enumerate() {
        let number = nth + 1;
        let old = hunk.old();
        if hunk.lines.iter().all(|(kind, _)| *kind == Kind::Kept) {
            return Err(invalid(format!("hunk {number} changes nothing")));
        }
        let named = if old.is_empty() {
            hunk.start
        } else {
            hunk.start.saturating_sub(1)
        };
        let at = if old.is_empty() {
            if named > text.lines.len() {
                return Err(EditError::new(
                    Code::NoMatch,
                    format!(
                        "hunk {number} goes after line {named}, and the file has {}",
                        text.lines.len()
                    ),
                ));
            }
            named
        } else if stands_at(text, named, &old) {
            named
        } else {
            let last = (text.lines.len() + 1).saturating_sub(old.len());
            let found: Vec<usize> = (0..last).filter(|at| stands_at(text, *at, &old)).collect();
            match found[..] {
                [at] => {
                    done.remarks.push(format!(
                        "hunk {number} names line {} and was used at line {}, the only place where its lines stand",
                        hunk.start,
                        at + 1
                    ));
                    at
                }
                [] => {
                    return Err(EditError::new(
                        Code::NoMatch,
                        format!("the old lines of hunk {number} are not in the file"),
                    ));
                }
                _ => {
                    return Err(EditError::new(
                        Code::NoMatch,
                        format!(
                            "the old lines of hunk {number} are not at line {}, and at {} other places",
                            hunk.start,
                            found.len()
                        ),
                    ));
                }
            }
        };
        let mut place = at;
        let mut open: Option<Change> = None;
        for (kind, line) in &hunk.lines {
            if *kind == Kind::Kept {
                done.changes.extend(open.take());
                place += 1;
                continue;
            }
            let change = open.get_or_insert(Change {
                from: place,
                to: place,
                new: Vec::new(),
                part,
            });
            if *kind == Kind::Old {
                place += 1;
                change.to = place;
            } else {
                change.new.push(line.clone());
            }
        }
        done.changes.extend(open);
        if hunk.old_is_cut || hunk.new_is_cut {
            if place != text.lines.len() {
                return Err(invalid(format!(
                    "hunk {number} speaks of the end of the file and does not reach it"
                )));
            }
            if hunk.old_is_cut && text.ends_with_newline() {
                return Err(EditError::new(
                    Code::NoMatch,
                    format!(
                        "hunk {number} says that the file has no newline at its end, and the file ends with a newline"
                    ),
                ));
            }
            done.ends_with_newline = Some(!hunk.new_is_cut);
        }
    }
    Ok(done)
}
