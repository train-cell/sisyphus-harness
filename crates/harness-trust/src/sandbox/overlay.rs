//! A disposable copy of a project: a run can change everything in it, and the project stays as it is.

use super::folder::open_folders;
use super::pattern::is_closed;
use super::plan::{closed_places, real_folder, refuse};
use crate::error::Result;
use crate::text::fold;
use std::fs;
use std::path::{Component, Path, PathBuf};
use tempfile::TempDir;

/// A larger project than this needs a worktree instead.
const MAX_ENTRIES: usize = 500_000;

/// The copy. It is removed when it is dropped.
#[derive(Debug)]
pub struct Overlay {
    folder: TempDir,
    root: PathBuf,
    left_out: Vec<PathBuf>,
}

fn failed(error: &std::io::Error) -> crate::TrustError {
    refuse(format!(
        "the copy of the project cannot be made: {}",
        error.kind()
    ))
}

impl Overlay {
    /// Copies a project without its git data, without `hidden` (absolute paths) and without the files that fit
    /// `unreadable`. Links that lead out of the project and things that are no files are left out too.
    pub fn new(
        project: &Path,
        hidden: &[PathBuf],
        unreadable: &[(String, Vec<String>)],
    ) -> Result<Self> {
        let source = real_folder(project)?;
        if closed_places()
            .iter()
            .any(|place| place.starts_with(&source))
        {
            return Err(refuse(
                "a home or another private place cannot be copied as a project",
            ));
        }
        let hidden: Vec<PathBuf> = hidden
            .iter()
            .map(|path| path.canonicalize().unwrap_or_else(|_| path.clone()))
            .collect();
        let folder = tempfile::Builder::new()
            .prefix("harness-overlay-")
            .tempdir()
            .map_err(|error| failed(&error))?;
        let root = folder
            .path()
            .canonicalize()
            .map_err(|error| failed(&error))?
            .join("project");
        fs::create_dir(&root).map_err(|error| failed(&error))?;
        let mut overlay = Self {
            folder,
            root,
            left_out: Vec::new(),
        };
        let mut waiting = vec![PathBuf::new()];
        let mut seen = 0;
        while let Some(relative) = waiting.pop() {
            for entry in fs::read_dir(source.join(&relative)).map_err(|error| failed(&error))? {
                let entry = entry.map_err(|error| failed(&error))?;
                seen += 1;
                if seen > MAX_ENTRIES {
                    return Err(refuse("the project is too large for a copy"));
                }
                let relative = relative.join(entry.file_name());
                let name = relative
                    .to_str()
                    .ok_or_else(|| refuse("a name in the project cannot be read"))?;
                let kind = entry.file_type().map_err(|error| failed(&error))?;
                let is_git = fold(&entry.file_name().to_string_lossy()) == ".git";
                let is_left_out = is_git
                    || hidden.iter().any(|path| *path == entry.path())
                    || is_closed(unreadable, name);
                if is_left_out || !overlay.copy(&source, &relative, kind)? {
                    overlay.left_out.push(relative);
                } else if kind.is_dir() {
                    waiting.push(relative);
                }
            }
        }
        overlay.left_out.sort();
        Ok(overlay)
    }

    /// Copies one entry. False when it does not belong into a copy.
    fn copy(&self, source: &Path, relative: &Path, kind: fs::FileType) -> Result<bool> {
        let (from, to) = (source.join(relative), self.root.join(relative));
        if kind.is_dir() {
            fs::create_dir(&to).map_err(|error| failed(&error))?;
        } else if kind.is_symlink() {
            let target = fs::read_link(&from).map_err(|error| failed(&error))?;
            if !stays_inside(relative, &target) {
                return Ok(false);
            }
            std::os::unix::fs::symlink(&target, &to).map_err(|error| failed(&error))?;
        } else if kind.is_file() {
            fs::copy(&from, &to).map_err(|error| failed(&error))?;
        } else {
            return Ok(false);
        }
        Ok(true)
    }

    /// The top of the copy, for `SandboxSpec::writable`.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// What is not in the copy, relative to the project.
    #[must_use]
    pub fn left_out(&self) -> &[PathBuf] {
        &self.left_out
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        open_folders(self.folder.path());
    }
}

/// True when a link at `relative` leads to a place in the same copy.
fn stays_inside(relative: &Path, target: &Path) -> bool {
    let mut depth = relative.components().count().saturating_sub(1);
    target.components().all(|part| match part {
        Component::Normal(_) => {
            depth += 1;
            true
        }
        Component::CurDir => true,
        Component::ParentDir if depth > 0 => {
            depth -= 1;
            true
        }
        _ => false,
    })
}
