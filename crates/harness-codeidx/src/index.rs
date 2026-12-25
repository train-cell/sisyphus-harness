//! The facts of all files of a project, kept by the content of each file.

use crate::facts::{Facts, Gap, GapKind, Language};
use crate::read::{self, MOST_BYTES};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

/// A file that was changed so shortly before it was read can be changed again without another time of change.
const FRESH_NANOS: u128 = 2_000_000_000;
/// Folders that hold no work of the project, for a folder without git.
const NOT_OURS: [&str; 8] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    "venv",
    "vendor",
    "site-packages",
];
const MOST_FILES: usize = 200_000;

#[derive(Debug, thiserror::Error)]
pub enum IndexError {
    #[error("the files of the project cannot be listed: {0}")]
    List(String),
}

/// A manifest gives a folder the name by which other files import it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Package {
    pub(crate) name: String,
    /// What each import path leads to, by its name below the package. Empty for the package itself.
    pub(crate) entries: BTreeMap<String, String>,
    /// The packages that it needs, by the name that its code uses.
    pub(crate) needs: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Content {
    Code(Language, Facts),
    Package(Package),
}

/// What says without reading that a file is still the same.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stamp {
    size: u64,
    modified: u128,
    /// The system sets this time at every change, and no program can set it back. Tools that copy or unpack do that with `modified`.
    changed: (i64, i64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    sha256: String,
    stamp: Stamp,
    read_at: u128,
    content: Content,
}

/// What an update did.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Updated {
    pub read: usize,
    pub kept: usize,
    pub removed: usize,
}

/// What a file had before somebody changed it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Earlier {
    pub path: String,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct Index {
    files: BTreeMap<String, Entry>,
    /// Code files and folders that are there and that this program may not look at. A folder ends with `/`.
    closed: BTreeSet<String>,
}

impl Index {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// How many files it has read.
    #[must_use]
    pub fn len(&self) -> usize {
        self.files.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    /// Brings the index in line with the folder. `paths` are all files that belong to the project, below `root` and with `/`. Only what
    /// has changed since the last time is read.
    pub fn update(&mut self, root: &Path, paths: &[String]) -> Updated {
        let wanted: BTreeSet<&String> = paths
            .iter()
            .filter(|path| kind_of(path).is_some())
            .collect();
        let places = paths.iter().filter(|path| path.ends_with('/'));
        let places = places.chain(wanted.iter().copied());
        self.closed = places
            .filter(|path| is_closed(root, path))
            .cloned()
            .collect();
        let before = self.files.len();
        self.files.retain(|path, _| wanted.contains(path));
        let mut done = Updated {
            removed: before - self.files.len(),
            ..Updated::default()
        };
        let mut open: Vec<(&String, Stamp)> = Vec::new();
        for path in wanted {
            let Some(stamp) = look(root, path) else {
                // It is gone, or it is a link. A link leads to a file that is listed itself or lies outside.
                done.removed += usize::from(self.files.remove(path).is_some());
                continue;
            };
            let is_known = self.files.get(path).is_some_and(|old| {
                old.stamp == stamp && stamp.modified + FRESH_NANOS < old.read_at
            });
            if is_known {
                done.kept += 1;
            } else {
                open.push((path, stamp));
            }
        }
        let workers = std::thread::available_parallelism().map_or(2, |all| (all.get() / 2).max(1));
        let share = open.len().div_ceil(workers).max(1);
        let files = &self.files;
        let new: Vec<(String, Entry)> = std::thread::scope(|scope| {
            let tasks: Vec<_> = open
                .chunks(share)
                .map(|part| {
                    scope.spawn(move || {
                        let read = |(path, stamp): &(&String, Stamp)| {
                            let entry = read_file(root, path, *stamp, files.get(*path));
                            ((*path).clone(), entry)
                        };
                        part.iter().map(read).collect::<Vec<_>>()
                    })
                })
                .collect();
            tasks
                .into_iter()
                .flat_map(|task| task.join().unwrap_or_default())
                .collect()
        });
        done.read = new.len();
        self.files.extend(new);
        done
    }

    /// Answers a question about the project as it was while these files had these texts. After it the index is as it was.
    pub(crate) fn as_before<T>(
        &mut self,
        texts: &[Earlier],
        question: impl FnOnce(&Self) -> T,
    ) -> T {
        let mut now = Vec::with_capacity(texts.len());
        for Earlier { path, text } in texts {
            let entry = Entry {
                sha256: String::new(),
                stamp: Stamp {
                    size: 0,
                    modified: 0,
                    changed: (0, 0),
                },
                read_at: 0,
                content: content_of(path, text),
            };
            now.push((path, self.files.insert(path.clone(), entry)));
        }
        let answer = question(self);
        // The last one first: a path can be there twice.
        for (path, entry) in now.into_iter().rev() {
            match entry {
                Some(entry) => self.files.insert(path.clone(), entry),
                None => self.files.remove(path),
            };
        }
        answer
    }

    pub(crate) fn code(&self) -> impl Iterator<Item = (&String, Language, &Facts)> {
        self.files
            .iter()
            .filter_map(|(path, entry)| match &entry.content {
                Content::Code(language, facts) => Some((path, *language, facts)),
                Content::Package(_) => None,
            })
    }

    pub(crate) fn packages(&self) -> impl Iterator<Item = (&String, &Package)> {
        self.files
            .iter()
            .filter_map(|(path, entry)| match &entry.content {
                Content::Package(package) => Some((path, package)),
                Content::Code(..) => None,
            })
    }

    /// Everything that the index does not know, by file.
    #[must_use]
    pub fn gaps(&self) -> Vec<Gap> {
        let of_file = |(path, _, facts): (&String, Language, &Facts)| {
            let gaps = facts.gaps.iter().map(|(kind, line)| Gap {
                path: path.clone(),
                kind: *kind,
                line: *line,
            });
            gaps.collect::<Vec<_>>()
        };
        let closed = self.closed.iter().map(|path| Gap {
            path: path.clone(),
            kind: GapKind::Unreadable,
            line: 0,
        });
        closed.chain(self.code().flat_map(of_file)).collect()
    }
}

enum FileKind {
    Code(Language),
    /// Code in it is not read.
    Mixed,
    Npm,
    Cargo,
}

fn kind_of(path: &str) -> Option<FileKind> {
    match path.rsplit('/').next()? {
        "package.json" => Some(FileKind::Npm),
        "Cargo.toml" => Some(FileKind::Cargo),
        _ => Language::of(path)
            .map(FileKind::Code)
            .or_else(|| Language::inside(path).map(|_| FileKind::Mixed)),
    }
}

/// The stamp of an ordinary file below the root.
pub(crate) fn look(root: &Path, path: &str) -> Option<Stamp> {
    let is_below = Path::new(path)
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let meta = fs::symlink_metadata(root.join(path))
        .ok()
        .filter(|_| is_below)?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    meta.is_file().then(|| Stamp {
        size: meta.len(),
        modified,
        changed: (meta.ctime(), meta.ctime_nsec()),
    })
}

/// True for a place that the sandbox or its rights keep from this program.
fn is_closed(root: &Path, path: &str) -> bool {
    let place = root.join(path);
    let seen = if path.ends_with('/') {
        fs::read_dir(place).map(drop)
    } else {
        fs::symlink_metadata(place).map(drop)
    };
    seen.is_err_and(|error| error.kind() == ErrorKind::PermissionDenied)
}

fn read_file(root: &Path, path: &str, stamp: Stamp, old: Option<&Entry>) -> Entry {
    let read_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let entry = |sha256: String, content: Content| Entry {
        sha256,
        stamp,
        read_at,
        content,
    };
    let gap = |kind| entry(String::new(), unknown(path, kind));
    if matches!(kind_of(path), Some(FileKind::Mixed)) {
        return gap(GapKind::Unreadable);
    }
    if stamp.size > MOST_BYTES as u64 {
        return gap(GapKind::TooLarge);
    }
    let Ok(bytes) = fs::read(root.join(path)) else {
        return gap(GapKind::Unreadable);
    };
    let mut sha256 = String::with_capacity(64);
    for byte in Sha256::digest(&bytes) {
        // Writing into a String cannot fail.
        let _ = write!(sha256, "{byte:02x}");
    }
    if let Some(old) = old.filter(|old| old.sha256 == sha256) {
        return entry(sha256, old.content.clone());
    }
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return gap(GapKind::Unreadable);
    };
    entry(sha256, content_of(path, text))
}

/// What is known about a file that nobody has read.
fn unknown(path: &str, kind: GapKind) -> Content {
    let language = Language::of(path).or_else(|| Language::inside(path));
    let facts = Facts {
        gaps: vec![(kind, 0)],
        ..Facts::default()
    };
    Content::Code(language.unwrap_or(Language::Python), facts)
}

fn content_of(path: &str, text: &str) -> Content {
    match kind_of(path) {
        _ if text.len() > MOST_BYTES => unknown(path, GapKind::TooLarge),
        Some(FileKind::Npm) => Content::Package(npm(text)),
        Some(FileKind::Cargo) => Content::Package(cargo(text)),
        Some(FileKind::Code(language)) => Content::Code(language, read::read(path, language, text)),
        Some(FileKind::Mixed) | None => unknown(path, GapKind::Unreadable),
    }
}

/// The name and the entries of a `package.json`.
fn npm(text: &str) -> Package {
    let value: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let mut entries = BTreeMap::new();
    // The first text in it: `{"types": "./a.ts", "default": "./b.ts"}` names files of the same code.
    let file = |value: &serde_json::Value| {
        let mut value = value;
        while let Some(object) = value.as_object() {
            value = object.values().next()?;
        }
        Some(value.as_str()?.trim_start_matches("./").to_owned())
    };
    match value.get("exports") {
        Some(serde_json::Value::Object(all)) if all.keys().any(|key| key.starts_with('.')) => {
            for (key, target) in all {
                if let Some(file) = file(target) {
                    entries.insert(
                        key.trim_start_matches('.')
                            .trim_start_matches('/')
                            .to_owned(),
                        file,
                    );
                }
            }
        }
        Some(one) => entries.extend(file(one).map(|file| (String::new(), file))),
        None => {
            let main = value.get("main").and_then(file);
            entries.extend(main.map(|file| (String::new(), file)));
        }
    }
    let kinds = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
    ];
    let needs = kinds.iter().filter_map(|kind| value.get(kind)?.as_object());
    let needs = needs.flat_map(|all| all.keys());
    Package {
        name: value["name"].as_str().unwrap_or_default().to_owned(),
        entries,
        needs: needs.map(|name| (name.clone(), name.clone())).collect(),
    }
}

/// The name of a crate, as other crates write it, and the names of the crates that it needs.
fn cargo(text: &str) -> Package {
    let code_name = |text: &str| text.trim().trim_matches('"').replace('-', "_");
    let mut done = Package::default();
    // `[dependencies.name]` has a part of its own for one crate.
    let (mut section, mut alone) = ("", None);
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            section = line.trim_matches(['[', ']']);
            alone = section
                .split_once("dependencies.")
                .map(|(_, name)| code_name(name));
            done.needs
                .extend(alone.clone().map(|name| (name.clone(), name)));
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if key == "name" && (section == "lib" || (section == "package" && done.name.is_empty())) {
            done.name = code_name(value);
        } else if let (Some(alone), "package") = (&alone, key) {
            done.needs.insert(alone.clone(), code_name(value));
        } else if section.ends_with("dependencies") {
            // `name = { package = "other name" }`, `name.workspace = true`.
            let name = code_name(key.split('.').next().unwrap_or(key));
            let whole = value
                .split_once("package")
                .and_then(|(_, rest)| rest.trim_start().strip_prefix('=')?.split('"').nth(1));
            let whole = whole.map_or_else(|| name.clone(), code_name);
            done.needs.insert(name, whole);
        }
    }
    done
}

/// The files of a project: what git knows or would take. Without git, or when git cannot read its data from here, everything that is no
/// build result. A folder that may not be listed is named with a `/` at its end.
pub fn files_of(root: &Path) -> Result<Vec<String>, IndexError> {
    if root.join(".git").exists()
        && let Ok(found) = of_git(root)
    {
        return Ok(found);
    }
    let failed = |error: std::io::Error| IndexError::List(error.to_string());
    let mut found = Vec::new();
    let mut open = vec![PathBuf::new()];
    while let Some(folder) = open.pop() {
        let entries = match fs::read_dir(root.join(&folder)) {
            Err(error)
                if error.kind() == ErrorKind::PermissionDenied && folder != Path::new("") =>
            {
                found.extend(folder.to_str().map(|folder| format!("{folder}/")));
                continue;
            }
            entries => entries.map_err(failed)?,
        };
        for entry in entries {
            let entry = entry.map_err(failed)?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let kind = entry.file_type().map_err(failed)?;
            let place = folder.join(name);
            if kind.is_dir() && !name.starts_with('.') && !NOT_OURS.contains(&name) {
                open.push(place);
            } else if kind.is_file() {
                found.extend(place.to_str().map(str::to_owned));
            }
        }
        if found.len() > MOST_FILES {
            return Err(IndexError::List(format!(
                "there are more than {MOST_FILES}"
            )));
        }
    }
    found.sort();
    Ok(found)
}

fn of_git(root: &Path) -> Result<Vec<String>, IndexError> {
    let done = Command::new("git")
        // A project can name programs in its settings that git starts. This question needs none of them.
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "ls-files",
            "-z",
        ])
        .args([
            "--cached",
            "--others",
            "--exclude-standard",
            "--deduplicate",
        ])
        .current_dir(root)
        .env_clear()
        .env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|error| IndexError::List(error.to_string()))?;
    if !done.status.success() {
        let text = String::from_utf8_lossy(&done.stderr);
        return Err(IndexError::List(
            text.lines().next().unwrap_or("git failed").to_owned(),
        ));
    }
    // Git goes on without a folder that it may not list, and only complains.
    let complaints = String::from_utf8_lossy(&done.stderr);
    let closed = complaints.lines().filter_map(|line| {
        let (_, rest) = line.split_once("could not open directory '")?;
        let folder = rest.rsplit_once('\'')?.0;
        Some(format!("{}/", folder.trim_end_matches('/')))
    });
    let names = done.stdout.split(|byte| *byte == 0);
    let names = names.filter_map(|name| std::str::from_utf8(name).ok());
    let mut names: Vec<String> = names
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .chain(closed)
        .collect();
    names.sort();
    Ok(names)
}
