//! What touches the files of somebody else: the search for models, and the tokenizers themselves. Both are behind one trait,
//! because a tokenizer file can hold a pattern that takes for ever or a rule that fills the memory, and no check of the
//! file finds all of them. So the kernel gives this work to a process of its own (`counting.rs` there).

use super::encoder::{Counted, Encoder};
use super::files::{self, Found, Mark, SearchError};
use crate::filters::{self, Filtered};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// Tokenizers that stay loaded. One takes up to some hundred megabytes, and a session rarely has more than two models.
const LOADED: usize = 2;

/// Why there is no answer.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ReadError {
    #[error("{0}")]
    Search(#[from] SearchError),
    #[error("{0}")]
    Failed(String),
}

pub trait Reader: std::fmt::Debug + Send + Sync {
    fn search(&self, root: &Path) -> Result<Found, ReadError>;

    /// Counts texts with the tokenizer that has this digest. Another content of the file is refused.
    fn count(&self, path: &Path, sha256: &str, texts: &[&str]) -> Result<Vec<Counted>, ReadError>;

    /// The output of a tool within `room` bytes (`filters`). It belongs to somebody else too, and it can be long. `sha256` is the
    /// digest of what is stored.
    fn filter(&self, sha256: &str, output: &str, room: usize) -> Result<Filtered, ReadError>;
}

/// Does the work in this process, and keeps the tokenizers that it used last.
#[derive(Debug, Default)]
pub struct Here {
    /// The one used last stands last.
    loaded: Mutex<Vec<Loaded>>,
}

#[derive(Debug)]
struct Loaded {
    sha256: String,
    encoder: Arc<Encoder>,
    /// The file that had this digest, and its mark from before it was read.
    file: (PathBuf, Option<Mark>),
}

impl Reader for Here {
    fn search(&self, root: &Path) -> Result<Found, ReadError> {
        Ok(files::search(root)?)
    }

    fn count(&self, path: &Path, sha256: &str, texts: &[&str]) -> Result<Vec<Counted>, ReadError> {
        let encoder = self.encoder(path, sha256).map_err(ReadError::Failed)?;
        texts
            .iter()
            .map(|text| encoder.count(text))
            .collect::<Result<_, _>>()
            .map_err(|error| ReadError::Failed(error.to_string()))
    }

    fn filter(&self, _: &str, output: &str, room: usize) -> Result<Filtered, ReadError> {
        Ok(filters::filter(output, room))
    }
}

impl Here {
    /// The tokenizer with this digest. The file is read again when it is not loaded, and also when it may be another one by
    /// now: an exact count promises the file that the model has, and not the one that it had.
    fn encoder(&self, path: &Path, sha256: &str) -> Result<Arc<Encoder>, String> {
        // One file is loaded at a time, so that two calls do not both load the same one.
        let mut loaded = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        let file = (path.to_owned(), files::mark(path));
        let known = loaded.iter().position(|entry| entry.sha256 == sha256);
        if let Some(mut entry) = known.map(|at| loaded.remove(at)) {
            if entry.file != file || file.1.is_none() {
                read_same(path, sha256)?;
                entry.file = file;
            }
            let encoder = Arc::clone(&entry.encoder);
            loaded.push(entry);
            return Ok(encoder);
        }
        let bytes = read_same(path, sha256)?;
        // The old one goes first, so that there are never more than `LOADED` in the memory.
        if loaded.len() >= LOADED {
            loaded.remove(0);
        }
        let encoder = Arc::new(Encoder::read(&bytes).map_err(|error| error.to_string())?);
        loaded.push(Loaded {
            sha256: sha256.to_owned(),
            encoder: Arc::clone(&encoder),
            file,
        });
        Ok(encoder)
    }
}

/// The file, when it still has this digest.
fn read_same(path: &Path, sha256: &str) -> Result<Vec<u8>, String> {
    let bytes = files::read_tokenizer(path)?;
    if files::digest(&bytes) == sha256 {
        Ok(bytes)
    } else {
        Err("the tokenizer file has changed; look for the models again".to_owned())
    }
}
