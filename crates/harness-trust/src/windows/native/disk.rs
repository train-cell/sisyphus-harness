//! The questions of `wall` about the disk.

use crate::error::{Code, Result, TrustError, io_error};
use crate::sandbox::pattern::closed_in;
use crate::text::Pattern;
use crate::windows::names::Place;
use crate::windows::wall::Disk;
use std::io::ErrorKind;
use std::path::Path;

pub(super) struct ThisDisk;

fn unread(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SandboxSpec,
        "a path of the sandbox cannot be used",
        error,
    )
}

/// What Windows says about a path, taken apart once more. A place that has only a device name or lies on another computer is refused.
fn place_of(path: &Path) -> Result<Place> {
    path.to_str()
        .ok_or_else(|| {
            TrustError::new(
                Code::SandboxSpec,
                "a path of the sandbox cannot be read as text",
            )
        })
        .and_then(Place::new)
}

impl Disk for ThisDisk {
    fn real(&self, place: &Place) -> Result<Option<Place>> {
        match Path::new(&place.verbatim()).canonicalize() {
            Ok(real) => place_of(&real).map(Some),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(unread(&error)),
        }
    }

    fn fitting(&self, folder: &Place, patterns: &[Pattern]) -> Result<Vec<Place>> {
        if patterns.is_empty() {
            return Ok(Vec::new());
        }
        let found = closed_in(Path::new(&folder.verbatim()), patterns).ok_or_else(|| {
            TrustError::new(
                Code::SandboxUnavailable,
                "the project cannot be searched for files that stay closed",
            )
        })?;
        found.iter().map(|path| place_of(path)).collect()
    }
}
