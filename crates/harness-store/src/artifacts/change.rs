//! What a new version changes (plan §10.1 step 4): how much of the files, what it asks for beyond the version before it, and a name of the
//! content that stays the same when a person would read the same. The numbers come from the files, never from whoever made them.

use super::key::key_of;
use super::{ArtifactStore, rights};
use crate::error::StoreError;
use std::collections::{BTreeMap, BTreeSet};

/// A line of this many letters counts as one, and a longer one as several. So does this much of a file that is no text.
const LETTERS: usize = 240;
/// Two texts with more pairs of lines than this are not compared line by line. Everything in them counts as changed then.
const MOST_PAIRS: usize = 4_000_000;
/// What a version changes against the one before it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// The files that are not the same, in order.
    pub files: Vec<String>,
    /// The lines that went and the lines that came.
    pub lines: usize,
    /// Only those that came.
    pub came: usize,
    /// The files that were not there before.
    pub new_files: Vec<String>,
    /// What the new version asks for and the old one did not: files that run, addresses, tools, and settings that came, went or changed. It
    /// names them and repeats no long or private value.
    pub asks_for: Vec<String>,
    /// The digest of the new content as a person reads it, without the names of its files.
    pub key: String,
}

pub(super) struct Part {
    pub bytes: Vec<u8>,
    pub executable: bool,
}

pub(super) type Parts = BTreeMap<String, Part>;

/// What the files of a part ask for that is not in the store, because it comes with the program. None of them is started.
#[must_use]
pub fn asked_by(files: &BTreeMap<String, Vec<u8>>) -> Vec<String> {
    let part = |(path, bytes): (&String, &Vec<u8>)| {
        let part = Part {
            bytes: bytes.clone(),
            executable: false,
        };
        (path.clone(), part)
    };
    rights::more(&Parts::new(), &files.iter().map(part).collect())
}

impl ArtifactStore {
    /// Compares two stored versions. Without `from` the whole version is new.
    pub fn change(
        &self,
        artifact_id: &str,
        from: Option<&str>,
        to: &str,
    ) -> Result<Change, StoreError> {
        let old = match from {
            Some(from) => self.parts(artifact_id, from)?,
            None => Parts::new(),
        };
        let new = self.parts(artifact_id, to)?;
        let paths: BTreeSet<&String> = old.keys().chain(new.keys()).collect();
        let mut files = Vec::new();
        let mut new_files = Vec::new();
        let (mut went, mut came) = (0, 0);
        for path in paths {
            let (before, after) = (old.get(path), new.get(path));
            let is_same = before.zip(after).is_some_and(|(before, after)| {
                before.bytes == after.bytes && before.executable == after.executable
            });
            if !is_same {
                files.push(path.clone());
                if before.is_none() {
                    new_files.push(path.clone());
                }
                let (some_went, some_came) = lines_between(bytes_of(before), bytes_of(after));
                went += some_went;
                came += some_came;
            }
        }
        Ok(Change {
            files,
            lines: went + came,
            came,
            new_files,
            asks_for: rights::more(&old, &new),
            key: key_of(&new),
        })
    }

    fn parts(&self, artifact_id: &str, digest: &str) -> Result<Parts, StoreError> {
        let manifest = self.get_manifest(artifact_id, digest)?;
        let files = manifest.files.iter().map(|file| {
            let part = Part {
                bytes: self.read_file(artifact_id, digest, &file.path.0)?,
                executable: file.executable,
            };
            Ok((file.path.0.clone(), part))
        });
        files.collect()
    }
}

fn bytes_of(part: Option<&Part>) -> &[u8] {
    part.map_or(&[], |part| &part.bytes)
}

/// How many lines went and how many came.
fn lines_between(old: &[u8], new: &[u8]) -> (usize, usize) {
    let (Ok(old), Ok(new)) = (std::str::from_utf8(old), std::str::from_utf8(new)) else {
        return (old.len().div_ceil(LETTERS), new.len().div_ceil(LETTERS));
    };
    let weight = |lines: &[&str]| -> usize {
        lines
            .iter()
            .map(|line| line.chars().count().div_ceil(LETTERS).max(1))
            .sum()
    };
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let starts = old.iter().zip(&new);
    let head = starts.take_while(|(a, b)| a == b).count();
    let (old, new) = (&old[head..], &new[head..]);
    let ends = old.iter().rev().zip(new.iter().rev());
    let tail = ends.take_while(|(a, b)| a == b).count();
    let (old, new) = (&old[..old.len() - tail], &new[..new.len() - tail]);
    if old.len().saturating_mul(new.len()) > MOST_PAIRS {
        return (weight(old), weight(new));
    }
    // The heaviest lines that both have in the same order stay. One row of the table is enough for its weight.
    let mut kept = vec![0_usize; new.len() + 1];
    for line in old {
        let mut before = 0;
        for (at, other) in new.iter().enumerate() {
            let above = kept[at + 1];
            kept[at + 1] = if line == other {
                before + weight(&[line])
            } else {
                above.max(kept[at])
            };
            before = above;
        }
    }
    let kept = kept[new.len()];
    (weight(old) - kept, weight(new) - kept)
}
