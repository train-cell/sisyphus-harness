//! The private folder of one run: its home, its temporary files, two files that show whether the sandbox holds, and the pipe
//! that tells the warden whether the kernel is still there.

use crate::error::{Code, Result, TrustError, io_error};
use std::fs;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// What the file inside says. The one outside says something else.
pub(super) const SIGN: &str = "inside";

const PREFIX: &str = "harness-box-";

/// Removed with everything in it when it is dropped.
#[derive(Debug)]
pub struct PrivateFolder {
    top: PathBuf,
    inside: PathBuf,
    /// The warden removes it.
    is_left: AtomicBool,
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
            .prefix(PREFIX)
            .tempdir()
            .map_err(|error| failed(&error))?;
        let top = folder
            .path()
            .canonicalize()
            .map_err(|error| failed(&error))?;
        let inside = top.join("in");
        for name in ["in", "in/home", "in/tmp", "in/results"] {
            fs::create_dir(top.join(name)).map_err(|error| failed(&error))?;
        }
        for (place, text) in [
            (inside.join("sign"), SIGN),
            (inside.join("go"), ""),
            (top.join("canary"), "outside"),
            (top.join("member"), ""),
        ] {
            fs::write(place, text).map_err(|error| failed(&error))?;
        }
        // From here on `drop` removes it, or the warden does.
        drop(folder.keep());
        Ok(Self {
            top,
            inside,
            is_left: AtomicBool::new(false),
        })
    }

    /// The folder that a kernel has made for a run, for the warden. The warden removes the folder, so it must be one: its name
    /// and its pipe say so, and it belongs to this user.
    pub(super) fn adopt(top: &Path) -> Result<Self> {
        let is_named = top
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(PREFIX));
        let is_real = top.canonicalize().is_ok_and(|real| real == top);
        let is_pipe = fs::symlink_metadata(top.join("life")).is_ok_and(|meta| {
            meta.file_type().is_fifo() && meta.uid() == nix::unistd::getuid().as_raw()
        });
        if !(is_named && is_real && is_pipe) {
            return Err(TrustError::new(
                Code::SandboxSpec,
                "this is no private folder of a run",
            ));
        }
        Ok(Self {
            top: top.to_path_buf(),
            inside: top.join("in"),
            is_left: AtomicBool::new(false),
        })
    }

    /// The warden still works and removes the folder itself.
    pub(super) fn leave(&self) {
        self.is_left.store(true, Ordering::SeqCst);
    }

    /// The whole folder. Only its part `inside` can be reached by the run.
    pub(super) fn top(&self) -> &Path {
        &self.top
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
        self.top.join("canary")
    }

    /// A file that the run may change and nobody else in a sandbox, so it says who belongs to the run. The run cannot remove,
    /// move or close it: a program without it would look like a stranger.
    pub(super) fn member(&self) -> PathBuf {
        self.top.join("member")
    }

    /// While this file is there, a program of the run may start. The warden takes it away before it looks for programs.
    pub(super) fn go(&self) -> PathBuf {
        self.inside.join("go")
    }

    /// The pipe whose only write end the kernel holds.
    pub(super) fn life(&self) -> PathBuf {
        self.top.join("life")
    }

    /// Made by the warden when it waits at its end of the pipe.
    pub(super) fn ready(&self) -> PathBuf {
        self.top.join("ready")
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        if self.is_left.load(Ordering::SeqCst) {
            return;
        }
        open_folders(&self.top);
        // intentionally ignored: what cannot be removed stays in the folder for temporary files, which the system clears.
        let _ = fs::remove_dir_all(&self.top);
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
