//! What touches the files of somebody else: the search for models, and the tokenizers themselves. Both are behind one trait,
//! because a tokenizer file can hold a pattern that takes for ever or a rule that fills the memory, and no check of the
//! file finds all of them. So the kernel gives this work to a process of its own (`counting.rs` there).

use super::encoder::{Counted, Encoder};
use super::files::{self, Found, SearchError};
use std::path::Path;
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
}

/// Does the work in this process, and keeps the tokenizers that it used last.
#[derive(Debug, Default)]
pub struct Here {
    /// The one used last stands last.
    loaded: Mutex<Vec<(String, Arc<Encoder>)>>,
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
}

impl Here {
    /// The tokenizer with this digest. The file is read again when it is not loaded.
    fn encoder(&self, path: &Path, sha256: &str) -> Result<Arc<Encoder>, String> {
        // One file is loaded at a time, so that two calls do not both load the same one.
        let mut loaded = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = loaded.iter().position(|(digest, _)| digest == sha256) {
            let entry = loaded.remove(at);
            let encoder = Arc::clone(&entry.1);
            loaded.push(entry);
            return Ok(encoder);
        }
        let bytes = files::read_tokenizer(path)?;
        if files::digest(&bytes) != sha256 {
            return Err("the tokenizer file has changed; look for the models again".to_owned());
        }
        // The old one goes first, so that there are never more than `LOADED` in the memory.
        if loaded.len() >= LOADED {
            loaded.remove(0);
        }
        let encoder = Arc::new(Encoder::read(&bytes).map_err(|error| error.to_string())?);
        loaded.push((sha256.to_owned(), Arc::clone(&encoder)));
        Ok(encoder)
    }
}
