//! The private folder of one run: its home, its temporary files, and two files that show whether the sandbox holds.

use crate::error::{Code, Result, TrustError, io_error};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

/// What the file inside says. The one outside says something else.
pub(super) const SIGN: &str = "inside";

/// Removed with everything in it when it is dropped.
#[derive(Debug)]
pub struct PrivateFolder {
    folder: TempDir,
    inside: PathBuf,
}

fn failed(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SandboxUnavailable,
        "the folder of the sandbox cannot be made",
        error,
    )
}

impl PrivateFolder {
    pub(super) fn new() -> Result<Self> {
        let folder = tempfile::Builder::new()
            .prefix("harness-box-")
            .tempdir()
            .map_err(|error| failed(&error))?;
        let real = folder
            .path()
            .canonicalize()
            .map_err(|error| failed(&error))?;
        let inside = real.join("in");
        for name in ["in", "in/home", "in/tmp", "in/results"] {
            fs::create_dir(real.join(name)).map_err(|error| failed(&error))?;
        }
        fs::write(inside.join("sign"), SIGN).map_err(|error| failed(&error))?;
        fs::write(real.join("canary"), "outside").map_err(|error| failed(&error))?;
        Ok(Self { folder, inside })
    }

    /// The part that the run can read and write.
    #[must_use]
    pub fn inside(&self) -> &Path {
        &self.inside
    }

    pub(super) fn home(&self) -> PathBuf {
        self.inside.join("home")
    }

    pub(super) fn temporary(&self) -> PathBuf {
        self.inside.join("tmp")
    }

    /// For what build tools make, when the run has no other place for it.
    pub(super) fn results(&self) -> PathBuf {
        self.inside.join("results")
    }

    /// A file that every program of the run can reach.
    pub(super) fn sign(&self) -> PathBuf {
        self.inside.join("sign")
    }

    /// A file next to it that no program of the run can reach.
    pub(super) fn canary(&self) -> PathBuf {
        self.inside.with_file_name("canary")
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        open_folders(self.folder.path());
    }
}

/// Makes every folder removable. A program may have taken away its own rights to a folder. Links are not followed.
pub(super) fn open_folders(top: &Path) {
    let mut waiting = vec![top.to_path_buf()];
    while let Some(folder) = waiting.pop() {
        // intentionally ignored: what cannot be opened stays behind, and removing the rest goes on.
        let _ = fs::set_permissions(&folder, fs::Permissions::from_mode(0o700));
        let entries = fs::read_dir(&folder).into_iter().flatten().flatten();
        waiting.extend(
            entries
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .map(|entry| entry.path()),
        );
    }
}
