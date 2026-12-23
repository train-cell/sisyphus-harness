//! Finds the tokenizer of each model below a folder: `tokenizer.json`, and beside it the chat template and the special
//! tokens (plan H6). It only looks. The folder belongs to another program and may hold anything, so links that lead out
//! of it are not followed, and the number of names and the size of a file have limits.

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

const TOKENIZER: &str = "tokenizer.json";
/// The largest known files have about 35 MB.
const LARGEST_TOKENIZER: u64 = 96 << 20;
const LARGEST_CONFIG: u64 = 8 << 20;
/// `models--owner--name/snapshots/<revision>/tokenizer.json` is the deepest layout in use.
const DEEPEST: usize = 5;
const MOST_NAMES: usize = 50_000;
/// The limits of the contract `TokenizerProfile`.
const MOST_SPECIAL: usize = 16_384;
const LONGEST_SPECIAL: usize = 256;

/// The files of one model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelFiles {
    pub model_id: String,
    pub revision: String,
    /// The tokenizer, relative to the folder that was searched, with `/` between the names.
    pub relative: String,
    /// Where the model has its tokenizer. Two models can have a link to the same file there.
    pub place: PathBuf,
    /// The same file with every link resolved.
    pub path: PathBuf,
    pub tokenizer_sha256: String,
    pub template_sha256: Option<String>,
    pub special_tokens: Vec<String>,
    pub tool_serialization: String,
}

/// A place that has no usable tokenizer, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skipped {
    pub path: String,
    pub reason: String,
}

/// What a search found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Found {
    pub models: Vec<ModelFiles>,
    pub skipped: Vec<Skipped>,
}

/// Why nothing was searched.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SearchError {
    #[error("the folder of the models must be an absolute path to a folder that can be read")]
    Root,
}

/// Looks at every model below `root`. The order is the order of the names.
pub fn search(root: &Path) -> Result<Found, SearchError> {
    if !root.is_absolute() {
        return Err(SearchError::Root);
    }
    let root = fs::canonicalize(root).map_err(|_| SearchError::Root)?;
    if fs::read_dir(&root).is_err() {
        return Err(SearchError::Root);
    }
    let mut search = Search {
        root,
        names: 0,
        found: Vec::new(),
        skipped: Vec::new(),
        buffer: Vec::new(),
    };
    search.folder(&search.root.clone(), 0);
    Ok(Found {
        models: search.found,
        skipped: search.skipped,
    })
}

struct Search {
    root: PathBuf,
    names: usize,
    found: Vec<ModelFiles>,
    skipped: Vec<Skipped>,
    /// Every tokenizer is read into this one. The system does not take a large freed one back at once, so with one for each
    /// file the memory would grow with the number of the models, up to the limit of the process that searches.
    buffer: Vec<u8>,
}

impl Search {
    fn folder(&mut self, folder: &Path, depth: usize) {
        let mut names: Vec<String> = Vec::new();
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            self.names += 1;
            if self.names > MOST_NAMES {
                if self.names == MOST_NAMES + 1 {
                    self.skip(
                        folder,
                        "the folder has too many files, so the rest was not searched",
                    );
                }
                return;
            }
            // A name that is no Unicode cannot stand in a profile.
            if let Ok(name) = entry.file_name().into_string() {
                names.push(name);
            }
        }
        names.sort_unstable();
        if names.iter().any(|name| name == TOKENIZER) {
            let mut buffer = std::mem::take(&mut self.buffer);
            let model = self.model(folder, &mut buffer);
            self.buffer = buffer;
            match model {
                Ok(model) => self.found.push(model),
                Err(reason) => self.skip(folder, &reason),
            }
            return;
        }
        if names.iter().any(|name| is_weights(name)) {
            self.skip(folder, "the model has no tokenizer.json");
            return;
        }
        for name in names
            .iter()
            .filter(|name| !name.starts_with('.') && *name != "blobs")
        {
            let path = folder.join(name);
            let is_link = fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_symlink());
            if !fs::metadata(&path).is_ok_and(|meta| meta.is_dir()) {
                continue;
            }
            if is_link {
                // It may lead out of the folder, or round in a circle.
                self.skip(&path, "the folder is a link, so it was not searched");
            } else if depth < DEEPEST {
                self.folder(&path, depth + 1);
            } else {
                self.skip(&path, "the folder lies too deep, so it was not searched");
            }
        }
    }

    fn model(&self, folder: &Path, bytes: &mut Vec<u8>) -> Result<ModelFiles, String> {
        let place = folder.join(TOKENIZER);
        let path = self
            .inside(&place)
            .ok_or("the tokenizer file is outside of the folder")?;
        read_into(&path, LARGEST_TOKENIZER, bytes)?;
        let special: AddedTokens = serde_json::from_slice(bytes)
            .map_err(|_| "the tokenizer file is not a tokenizer.json")?;
        let config = self.json(folder, "tokenizer_config.json")?;
        let template = self.template(folder, config.as_ref())?;
        let relative = place
            .strip_prefix(&self.root)
            .ok()
            .and_then(Path::to_str)
            .map(str::to_owned)
            .ok_or("the path cannot be written as text")?;
        let tokenizer_sha256 = digest(bytes);
        let template_sha256 = template.as_ref().map(|text| digest(text.as_bytes()));
        let (model_id, revision) = self.names_of(folder);
        let files = digest(format!("{tokenizer_sha256}{template_sha256:?}").as_bytes());
        Ok(ModelFiles {
            model_id,
            revision: revision.unwrap_or_else(|| format!("files-{}", &files[..12])),
            relative,
            place,
            path,
            tokenizer_sha256,
            template_sha256,
            special_tokens: special_tokens(special, config.as_ref()),
            tool_serialization: tool_serialization(template.as_deref()).to_owned(),
        })
    }

    /// The file with every link resolved, when it is still below the root.
    fn inside(&self, path: &Path) -> Option<PathBuf> {
        fs::canonicalize(path)
            .ok()
            .filter(|real| real.starts_with(&self.root))
    }

    /// A file beside the tokenizer, or none when there is none. One that lies outside is not "none": without it the profile
    /// would say something else about the model, and nobody would hear why.
    fn beside(&self, folder: &Path, name: &str) -> Result<Option<PathBuf>, String> {
        let path = folder.join(name);
        if fs::symlink_metadata(&path).is_err() {
            return Ok(None);
        }
        self.inside(&path)
            .map(Some)
            .ok_or_else(|| format!("{name} is outside of the folder"))
    }

    fn json(&self, folder: &Path, name: &str) -> Result<Option<Value>, String> {
        let Some(path) = self.beside(folder, name)? else {
            return Ok(None);
        };
        let bytes = read(&path, LARGEST_CONFIG)?;
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| format!("{name} is not JSON"))
    }

    /// The chat template: a file of its own, or a member of the configuration.
    fn template(&self, folder: &Path, config: Option<&Value>) -> Result<Option<String>, String> {
        if let Some(path) = self.beside(folder, "chat_template.jinja")? {
            let bytes = read(&path, LARGEST_CONFIG)?;
            return String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| "the chat template is not text".to_owned());
        }
        Ok(
            match config.and_then(|config| config.get("chat_template")) {
                None | Some(Value::Null) => None,
                Some(Value::String(text)) => Some(text.clone()),
                Some(named) => Some(named.to_string()),
            },
        )
    }

    /// The model as its owner writes it, and its revision when the folder says so.
    fn names_of(&self, folder: &Path) -> (String, Option<String>) {
        let relative = folder.strip_prefix(&self.root).unwrap_or(folder);
        let parts: Vec<&str> = relative.iter().filter_map(|part| part.to_str()).collect();
        if let [.., model, "snapshots", revision] = parts.as_slice()
            && let Some(name) = model.strip_prefix("models--")
        {
            return (name.replacen("--", "/", 1), Some((*revision).to_owned()));
        }
        if parts.is_empty() {
            let own = self
                .root
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("model");
            return (own.to_owned(), None);
        }
        (parts.join("/"), None)
    }

    fn skip(&mut self, folder: &Path, reason: &str) {
        let path = folder
            .strip_prefix(&self.root)
            .unwrap_or(folder)
            .to_string_lossy()
            .into_owned();
        self.skipped.push(Skipped {
            path: if path.is_empty() {
                ".".to_owned()
            } else {
                path
            },
            reason: reason.to_owned(),
        });
    }
}

fn is_weights(name: &str) -> bool {
    [".gguf", ".safetensors", ".bin"]
        .iter()
        .any(|end| name.ends_with(end))
}

fn read(path: &Path, largest: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    read_into(path, largest, &mut bytes)?;
    Ok(bytes)
}

/// The bytes of an ordinary file up to a size, instead of what was in `bytes`. A pipe or a device would never end.
fn read_into(path: &Path, largest: u64, bytes: &mut Vec<u8>) -> Result<(), String> {
    let named = |what: &str| {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned());
        format!("{} {what}", name.unwrap_or_default())
    };
    let meta = fs::metadata(path).map_err(|_| named("cannot be read"))?;
    if !meta.is_file() {
        return Err(named("is not an ordinary file"));
    }
    bytes.clear();
    File::open(path)
        .and_then(|file| file.take(largest + 1).read_to_end(bytes))
        .map_err(|_| named("cannot be read"))?;
    if bytes.len() as u64 > largest {
        return Err(named("is too large"));
    }
    Ok(())
}

/// The tokenizer again, for a count.
pub fn read_tokenizer(path: &Path) -> Result<Vec<u8>, String> {
    read(path, LARGEST_TOKENIZER)
}

/// What the system says about a file without reading it. The time of the last change of its entry cannot be set by hand, so a
/// file that still has the same mark still has the same content.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mark([i64; 7]);

/// The mark of a file, or none when it cannot be looked at.
pub fn mark(path: &Path) -> Option<Mark> {
    let meta = fs::metadata(path).ok()?;
    Some(Mark([
        meta.dev().cast_signed(),
        meta.ino().cast_signed(),
        meta.size().cast_signed(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    ]))
}

pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The part of the file that the profile needs. The vocabulary is read over, because it is most of the file.
#[derive(Deserialize)]
struct AddedTokens {
    #[serde(default)]
    added_tokens: Vec<AddedToken>,
    #[serde(rename = "model")]
    _model: IgnoredAny,
}

#[derive(Deserialize)]
struct AddedToken {
    content: String,
    #[serde(default)]
    special: bool,
}

fn special_tokens(file: AddedTokens, config: Option<&Value>) -> Vec<String> {
    let of_config = ["bos_token", "eos_token", "pad_token", "unk_token"]
        .into_iter()
        .filter_map(|name| {
            let token = config?.get(name)?;
            token
                .as_str()
                .or_else(|| token.get("content")?.as_str())
                .map(str::to_owned)
        });
    let of_file = file
        .added_tokens
        .into_iter()
        .filter(|token| token.special)
        .map(|token| token.content);
    let mut seen = BTreeSet::new();
    of_file
        .chain(of_config)
        .filter(|token| {
            !token.is_empty()
                && token.chars().count() <= LONGEST_SPECIAL
                && seen.insert(token.clone())
        })
        .take(MOST_SPECIAL)
        .collect()
}

/// How the template writes the tools, as far as its text shows it.
fn tool_serialization(template: Option<&str>) -> &'static str {
    match template {
        Some(text) if text.contains("tojson(indent") => "template_json_indented",
        Some(text) if text.contains("tojson") => "template_json",
        _ => "unknown",
    }
}
