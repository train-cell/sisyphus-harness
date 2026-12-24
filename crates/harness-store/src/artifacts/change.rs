//! What a new version changes (plan §10.1 step 4): how much of the files, what it asks for beyond the version before it, and a name of the
//! content that stays the same when only capitals and spaces differ. The numbers come from the files, never from whoever made them.

use super::ArtifactStore;
use super::ring::file_floor;
use crate::error::StoreError;
use crate::hash::sha256_hex;
use crate::names::nfc;
use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::artifact_generated::TrustRing;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// A line of this many letters counts as one, and a longer one as several. So does this much of a file that is no text.
const LETTERS: usize = 240;
/// Two texts with more pairs of lines than this are not compared line by line. Everything in them counts as changed then.
const MOST_PAIRS: usize = 4_000_000;
/// The members of a JSON file that give somebody a right or a place.
const RIGHTS: &[&str] = &[
    "allow",
    "allowed_providers",
    "allowed_tools",
    "args",
    "capabilities",
    "command",
    "direct_tools",
    "env",
    "hosts",
    "network",
    "paths",
    "permission",
    "permissions",
    "providers",
    "scopes",
    "secrets",
    "servers",
    "tools",
];
/// Members that protect something as long as they are true.
const PROTECTIONS: &[&str] = &["local_only", "security"];

/// What a version changes against the one before it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// The files that are not the same, in order.
    pub files: Vec<String>,
    /// The lines that went and the lines that came.
    pub lines: usize,
    /// What the new version asks for and the old one did not: tools, permissions, addresses, files that run.
    pub asks_for: Vec<String>,
    /// The digest of the new content without capitals, spaces and the order of JSON members.
    pub key: String,
}

struct Part {
    bytes: Vec<u8>,
    executable: bool,
}

type Parts = BTreeMap<String, Part>;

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
        let mut lines = 0;
        for path in paths {
            let (before, after) = (old.get(path), new.get(path));
            let is_same = before.zip(after).is_some_and(|(before, after)| {
                before.bytes == after.bytes && before.executable == after.executable
            });
            if !is_same {
                files.push(path.clone());
                let bytes =
                    |part: Option<&Part>| part.map_or(Vec::new(), |part| part.bytes.clone());
                lines += lines_between(&bytes(before), &bytes(after));
            }
        }
        let asked: BTreeSet<String> = rights_of(&old);
        Ok(Change {
            files,
            lines,
            asks_for: rights_of(&new).difference(&asked).cloned().collect(),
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

/// How many lines went and came.
fn lines_between(old: &[u8], new: &[u8]) -> usize {
    let (Ok(old), Ok(new)) = (std::str::from_utf8(old), std::str::from_utf8(new)) else {
        return old.len().div_ceil(LETTERS) + new.len().div_ceil(LETTERS);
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
        return weight(old) + weight(new);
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
    weight(old) + weight(new) - 2 * kept[new.len()]
}

/// Everything that these files ask for, in small letters.
fn rights_of(parts: &Parts) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for (path, part) in parts {
        let has_shebang = part.bytes.starts_with(b"#!");
        if file_floor(path, part.executable, has_shebang) != TrustRing::Ring2a {
            found.insert(format!("runs: {path}"));
        }
        let is_json = path.to_ascii_lowercase().ends_with(".json");
        let Ok(text) = std::str::from_utf8(&part.bytes) else {
            if is_json {
                found.insert(format!("{path}: unreadable"));
            }
            continue;
        };
        for address in addresses_in(text) {
            found.insert(format!("address: {address}"));
        }
        if is_json {
            match serde_json::from_str::<Value>(text) {
                Ok(value) => rights_in(&value, None, &mut found),
                Err(_) => {
                    found.insert(format!("{path}: unreadable"));
                }
            }
        }
        for tool in tools_in(text) {
            found.insert(format!("allowed-tools: {tool}"));
        }
    }
    found
}

fn rights_in(value: &Value, right: Option<&str>, found: &mut BTreeSet<String>) {
    match value {
        Value::Object(members) => {
            for (name, value) in members {
                let small = name.to_lowercase().replace('-', "_");
                if PROTECTIONS.contains(&small.as_str()) && *value != Value::Bool(true) {
                    found.insert(format!("{small}: {value}"));
                }
                let own = RIGHTS.iter().find(|right| **right == small).copied();
                // The names of members below a right are asked for too, for example the variables of `env`.
                if let (None, Some(above)) = (own, right) {
                    found.insert(format!("{above}: {small}"));
                }
                rights_in(value, own.or(right), found);
            }
        }
        Value::Array(items) => {
            for item in items {
                rights_in(item, right, found);
            }
        }
        Value::Null => {}
        Value::String(text) => {
            if let Some(right) = right {
                found.insert(format!("{right}: {}", text.to_lowercase()));
            }
        }
        Value::Bool(_) | Value::Number(_) => {
            if let Some(right) = right {
                found.insert(format!("{right}: {value}"));
            }
        }
    }
}

/// The hosts of every address in a text, with their ports and without the names of people before an `@`. `session://` is no address: it
/// is the place in our own record where a person taught a lesson.
fn addresses_in(text: &str) -> Vec<String> {
    let ends = |letter: char| {
        letter.is_whitespace() || "/?#\"'`<>()[]{}|\\,;".contains(letter) || letter.is_control()
    };
    let is_own = |before: &str| {
        before.strip_suffix("session").is_some_and(|rest| {
            !rest.ends_with(|letter: char| letter.is_alphanumeric() || "+-.".contains(letter))
        })
    };
    text.match_indices("://")
        .filter(|(at, _)| !is_own(&text[..*at]))
        .map(|(at, mark)| {
            let rest = &text[at + mark.len()..];
            // The address of a computer in its newest form stands in brackets.
            let host = match rest.strip_prefix('[') {
                Some(inner) => inner.split(']').next().unwrap_or_default(),
                None => rest.split(ends).next().unwrap_or_default(),
            };
            let host = host.rsplit('@').next().unwrap_or_default();
            host.trim_end_matches(['.', ':']).to_lowercase()
        })
        .filter(|host| !host.is_empty())
        .collect()
}

/// The tools that the head of a skill asks for, in one line or in a list.
fn tools_in(text: &str) -> Vec<String> {
    let mut lines = text.lines();
    if lines.next().is_none_or(|first| first.trim_end() != "---") {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut is_inside = false;
    for line in lines.take_while(|line| line.trim_end() != "---") {
        let words = if let Some((name, words)) = line
            .split_once(':')
            .filter(|_| !line.starts_with([' ', '\t', '-']))
        {
            is_inside = name.trim().trim_matches(['"', '\'']).to_lowercase() == "allowed-tools";
            words
        } else {
            line.trim_start().trim_start_matches('-')
        };
        if is_inside {
            let words = words.trim().trim_start_matches('[').trim_end_matches(']');
            let words = words
                .split(',')
                .map(|word| word.trim().trim_matches(['"', '\'']));
            found.extend(words.filter(|word| !word.is_empty()).map(str::to_lowercase));
        }
    }
    found
}

fn key_of(parts: &Parts) -> String {
    let mut all = String::new();
    for (path, part) in parts {
        let plain = match std::str::from_utf8(&part.bytes) {
            Ok(text) => {
                let value = serde_json::from_str::<Value>(text).ok();
                let same_order = value.map(|value| canonical_json(&value));
                let text = nfc(same_order.as_deref().unwrap_or(text)).to_lowercase();
                text.split_whitespace().collect::<Vec<_>>().join(" ")
            }
            Err(_) => sha256_hex(&part.bytes),
        };
        // The digest of each part keeps the end of one file apart from the beginning of the next one.
        all.push_str(&format!("{path}\n{}\n", sha256_hex(plain.as_bytes())));
    }
    sha256_hex(all.as_bytes())
}
