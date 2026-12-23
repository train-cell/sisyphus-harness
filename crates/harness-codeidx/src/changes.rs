//! Which files of a project have changed since somebody asked last.
//!
//! A language server keeps what it has read and cannot see in the sandbox what other programs do to the files. Whoever talks with it asks
//! here first, and tells it.

use crate::index::look;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// More than this is not worth a list. Then it is better to read everything again.
const MOST: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Fate {
    New,
    Changed,
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Moved {
    pub path: String,
    pub fate: Fate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Changes {
    /// For the next question.
    pub mark: String,
    /// False when the mark is none of this program, or when too much has changed. Then `files` is empty and anything can be different.
    pub is_known: bool,
    pub files: Vec<Moved>,
}

/// What a file was at each look: its size and the time of its last change, or nothing.
type State = Option<(u64, u128)>;

#[derive(Debug)]
struct Watched {
    now: State,
    /// Since which look it is so.
    since: u64,
    /// The look that saw it for the first time after it was not there.
    came: u64,
}

#[derive(Debug)]
pub struct Watch {
    /// Another run of this program has another name, so its marks mean nothing here.
    name: String,
    looks: u64,
    files: BTreeMap<String, Watched>,
}

impl Default for Watch {
    fn default() -> Self {
        let born = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        Self {
            name: format!("{born:x}.{:x}", std::process::id()),
            looks: 0,
            files: BTreeMap::new(),
        }
    }
}

impl Watch {
    /// Looks at the files that the project has now, and says what is different since the look with this mark.
    pub fn look(&mut self, root: &Path, paths: &[String], mark: Option<&str>) -> Changes {
        self.looks += 1;
        let at = self.looks;
        let there: BTreeMap<&String, State> = paths
            .iter()
            .filter_map(|path| look(root, path).map(|state| (path, Some(state))))
            .collect();
        for (path, file) in &mut self.files {
            if file.now.is_some() && !there.contains_key(path) {
                (file.now, file.since) = (None, at);
            }
        }
        for (path, now) in there {
            let file = self.files.entry(path.clone()).or_insert(Watched {
                now: None,
                since: at,
                came: at,
            });
            if file.now.is_none() {
                file.came = at;
            }
            if file.now != now {
                (file.now, file.since) = (now, at);
            }
        }
        let since = mark
            .and_then(|mark| {
                mark.strip_prefix(&self.name)?
                    .strip_prefix('-')?
                    .parse()
                    .ok()
            })
            .filter(|since| *since < at);
        let files = since.map_or_else(Vec::new, |since: u64| {
            let moved = self.files.iter().filter(|(_, file)| file.since > since);
            moved
                .map(|(path, file)| Moved {
                    path: path.clone(),
                    fate: match file.now {
                        None => Fate::Gone,
                        Some(_) if file.came > since => Fate::New,
                        Some(_) => Fate::Changed,
                    },
                })
                .collect()
        });
        let is_known = since.is_some() && files.len() <= MOST;
        Changes {
            mark: format!("{}-{at}", self.name),
            is_known,
            files: if is_known { files } else { Vec::new() },
        }
    }
}
