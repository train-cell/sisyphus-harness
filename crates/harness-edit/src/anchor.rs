//! Short names for the lines of a file.
//!
//! A line that stands in the file once is named by some letters of the hash of its content, so its anchor stays the same when other
//! lines change. A line that stands there several times (`}`, an empty line) also gets some letters of a hash over the lines around it.
//! When even those are the same, the anchor counts the occurrence and names the version of the file. After any change of the file it is
//! refused, so it never means another line of the same content.

use crate::error::{Code, EditError, Result};
use crate::text::Text;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

/// An anchor has at least so many letters of the hash of its line.
pub const MIN_LETTERS: usize = 4;
/// An old anchor of a doubled line must not fit another one of them by chance. With two letters that happened once in a thousand times.
const MIN_AROUND: usize = 4;
/// 50 bits: two contents with the same letters are not met in practice, and if they are, both count as the same content.
const LETTERS: usize = 10;
const VERSION: usize = 4;
/// Without i, l, o and u, which are mistaken for others.
const ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";

fn letters(parts: &[&[u8]]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    let mut number = [0; 8];
    number.copy_from_slice(&hash.finalize()[..8]);
    let number = u64::from_be_bytes(number);
    (0..LETTERS)
        .map(|at| ALPHABET[(number >> (59 - 5 * at)) as usize & 31] as char)
        .collect()
}

fn shared(one: &str, other: &str) -> usize {
    one.bytes()
        .zip(other.bytes())
        .take_while(|(a, b)| a == b)
        .count()
}

/// For each different name the number of letters by which it is told from the others.
fn lengths<'a>(names: impl Iterator<Item = &'a str>, least: usize) -> HashMap<&'a str, usize> {
    let mut sorted: Vec<&str> = names.collect();
    sorted.sort_unstable();
    sorted.dedup();
    let near = |at: usize| {
        let before = at.checked_sub(1).map(|k| shared(sorted[k], sorted[at]));
        let after = sorted.get(at + 1).map(|next| shared(sorted[at], next));
        before.max(after).unwrap_or(0)
    };
    (0..sorted.len())
        .map(|at| (sorted[at], (near(at) + 1).max(least).min(LETTERS)))
        .collect()
}

/// The anchors of one version of a file.
#[derive(Debug)]
pub struct Anchors {
    names: Vec<String>,
    /// The hash of each line, and of each line with its neighbours.
    lines: Vec<String>,
    around: Vec<String>,
    version: String,
}

impl Anchors {
    pub(crate) fn of(text: &Text<'_>, digest: &str) -> Self {
        let count = text.lines.len();
        let lines: Vec<String> = (0..count).map(|at| letters(&[text.content(at)])).collect();
        // The start and the end of the file are neighbours too, and no line has their length.
        let neighbour = |at: Option<usize>| match at {
            Some(at) if at < count => vec![b"=", text.content(at)],
            _ => vec![b"|".as_slice()],
        };
        let around: Vec<String> = (0..count)
            .map(|at| {
                let mut parts = neighbour(at.checked_sub(1));
                parts.push(text.content(at));
                parts.extend(neighbour(Some(at + 1)));
                letters(&parts)
            })
            .collect();
        let version = digest[..VERSION].to_owned();
        let mut same: HashMap<&str, Vec<usize>> = HashMap::new();
        for (at, name) in lines.iter().enumerate() {
            same.entry(name).or_default().push(at);
        }
        let short = lengths(lines.iter().map(String::as_str), MIN_LETTERS);
        let mut names = vec![String::new(); count];
        for (name, places) in &same {
            let line = &name[..short[name]];
            if let [only] = places[..] {
                line.clone_into(&mut names[only]);
                continue;
            }
            let near = lengths(places.iter().map(|at| around[*at].as_str()), MIN_AROUND);
            let mut times: HashMap<&str, usize> = HashMap::new();
            for at in places {
                *times.entry(around[*at].as_str()).or_default() += 1;
            }
            for (nth, at) in places.iter().enumerate() {
                let own = around[*at].as_str();
                names[*at] = if times[own] == 1 {
                    format!("{line}+{}", &own[..near[own]])
                } else {
                    format!("{line}.{}@{version}", nth + 1)
                };
            }
        }
        Self {
            names,
            lines,
            around,
            version,
        }
    }

    #[must_use]
    pub fn name(&self, at: usize) -> &str {
        &self.names[at]
    }

    /// The one line that an anchor names.
    pub(crate) fn find(&self, anchor: &str) -> Result<usize> {
        let asked = anchor.trim();
        let found = self
            .candidates(asked)
            .ok_or_else(|| EditError::new(Code::Invalid, format!("{asked:.60?} is no anchor")))?;
        match found[..] {
            [at] => Ok(at),
            [] => Err(EditError::new(
                Code::StaleAnchor,
                format!("no line has the anchor {asked}; read the lines again"),
            )),
            _ => {
                let some: Vec<String> = found
                    .iter()
                    .take(5)
                    .map(|at| format!("{} (line {})", self.names[*at], at + 1))
                    .collect();
                Err(EditError::new(
                    Code::StaleAnchor,
                    format!(
                        "{} lines have the anchor {asked} now: {}",
                        found.len(),
                        some.join(", ")
                    ),
                ))
            }
        }
    }

    fn candidates(&self, asked: &str) -> Option<Vec<usize>> {
        let is_name = |text: &str, least: usize| {
            (least..=LETTERS).contains(&text.len()) && text.bytes().all(|b| ALPHABET.contains(&b))
        };
        if let Some((line, rest)) = asked.split_once('.') {
            let (nth, version) = rest.split_once('@')?;
            let nth: usize = nth.parse().ok().filter(|nth| *nth > 0)?;
            if !is_name(line, MIN_LETTERS) || version.len() != VERSION {
                return None;
            }
            let is_this = version == self.version;
            let at = is_this.then(|| self.starting(line).into_iter().nth(nth - 1));
            return Some(at.flatten().into_iter().collect());
        }
        let (line, around) = match asked.split_once('+') {
            Some((line, around)) if is_name(around, MIN_AROUND) => (line, around),
            Some(_) => return None,
            None => (asked, ""),
        };
        is_name(line, MIN_LETTERS).then(|| {
            let mut found = self.starting(line);
            found.retain(|at| self.around[*at].starts_with(around));
            found
        })
    }

    fn starting(&self, line: &str) -> Vec<usize> {
        let all = self.lines.iter().enumerate();
        all.filter(|(_, name)| name.starts_with(line))
            .map(|(at, _)| at)
            .collect()
    }
}
