//! What this kernel could not do as it should, for whoever asks for its health. None of it stops the kernel: a harness that does not start
//! because of one damaged record could not take a harmful change back either. The log keeps each of them for longer.

use crate::home::Home;
use crate::logs;
use serde::Serialize;
use std::sync::{Mutex, PoisonError};

/// Somebody who has more troubles than this has seen enough.
const MOST: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Trouble {
    pub code: &'static str,
    pub artifact_id: Option<String>,
    pub candidate_id: Option<String>,
    /// For people, in English, without a path and without a text of anybody.
    pub detail: &'static str,
}

/// All of them since the start, each one once.
pub struct Troubles {
    home: Option<Home>,
    all: Mutex<Vec<Trouble>>,
}

impl Troubles {
    #[must_use]
    pub const fn new(home: Home) -> Self {
        Self {
            home: Some(home),
            all: Mutex::new(Vec::new()),
        }
    }

    /// For a store that nobody asks for its health.
    #[must_use]
    pub const fn untold() -> Self {
        Self {
            home: None,
            all: Mutex::new(Vec::new()),
        }
    }

    pub fn tell(&self, trouble: Trouble) {
        let mut all = self.all.lock().unwrap_or_else(PoisonError::into_inner);
        if all.contains(&trouble) || all.len() >= MOST {
            return;
        }
        if let Some(home) = &self.home {
            let name = |id: &Option<String>| id.clone().unwrap_or_else(|| "none".into());
            logs::line(
                home,
                &format!(
                    "trouble code={} artifact={} change={}: {}",
                    trouble.code,
                    name(&trouble.artifact_id),
                    name(&trouble.candidate_id),
                    trouble.detail
                ),
            );
        }
        all.push(trouble);
    }

    #[must_use]
    pub fn all(&self) -> Vec<Trouble> {
        self.all
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}
