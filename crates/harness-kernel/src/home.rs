//! The app home and its folders (decision 0002, "$APP_HOME"). Every folder is 0700 and owned by this user. The kernel
//! refuses a folder of another user or one that others may write, before anything starts.

use harness_store::fsx;
use std::fmt;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// The folders below the home, created at the first start.
pub const FOLDERS: [&str; 6] = ["run", "state", "store", "logs", "config", "secrets"];

/// Why the home is refused.
#[derive(Debug)]
pub enum HomeError {
    /// A folder belongs to another user.
    OtherOwner(PathBuf),
    /// A folder is writable by its group or by others.
    WritableByOthers(PathBuf),
    /// The file system refused a folder.
    Io(PathBuf, std::io::Error),
}

impl fmt::Display for HomeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OtherOwner(path) => {
                write!(f, "the folder {} belongs to another user", path.display())
            }
            Self::WritableByOthers(path) => {
                write!(f, "the folder {} is writable by others", path.display())
            }
            Self::Io(path, error) => {
                write!(f, "the folder {} cannot be used: {error}", path.display())
            }
        }
    }
}

impl std::error::Error for HomeError {}

/// A checked app home.
#[derive(Debug, Clone)]
pub struct Home {
    root: PathBuf,
}

impl Home {
    /// Creates the home and its folders when they are missing, then checks every folder that exists.
    pub fn prepare(root: &Path) -> Result<Self, HomeError> {
        let root = root.to_path_buf();
        fsx::create_private_dir(&root)
            .map_err(|error| HomeError::Io(root.clone(), io_of(error)))?;
        check(&root)?;
        for folder in FOLDERS {
            let path = root.join(folder);
            fsx::create_private_dir(&path)
                .map_err(|error| HomeError::Io(path.clone(), io_of(error)))?;
            check(&path)?;
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn run_dir(&self) -> PathBuf {
        self.root.join("run")
    }

    pub fn socket(&self) -> PathBuf {
        self.run_dir().join("kernel.sock")
    }

    pub fn state_dir(&self) -> PathBuf {
        self.root.join("state")
    }

    pub fn ledger_path(&self) -> PathBuf {
        self.state_dir().join("ledger.sqlite")
    }

    pub fn store_dir(&self) -> PathBuf {
        self.root.join("store")
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }
}

fn io_of(error: harness_store::StoreError) -> std::io::Error {
    std::io::Error::other(error.message().to_owned())
}

/// A folder must belong to this user and must not be writable by its group or by others: what is in it may not be ours.
/// One that others may only read becomes private.
fn check(path: &Path) -> Result<(), HomeError> {
    let meta = fs::metadata(path).map_err(|error| HomeError::Io(path.to_path_buf(), error))?;
    if meta.uid() != nix::unistd::geteuid().as_raw() {
        return Err(HomeError::OtherOwner(path.to_path_buf()));
    }
    if meta.mode() & 0o022 != 0 {
        return Err(HomeError::WritableByOthers(path.to_path_buf()));
    }
    if meta.mode() & 0o077 != 0 {
        fs::set_permissions(path, fs::Permissions::from_mode(fsx::PRIVATE_DIR))
            .map_err(|error| HomeError::Io(path.to_path_buf(), error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The root of the disk belongs to the system. It is only looked at here.
    #[test]
    fn a_folder_of_another_user_is_refused_before_anything_is_made_in_it() {
        let refused = check(Path::new("/"));
        assert!(
            matches!(&refused, Err(HomeError::OtherOwner(path)) if path == Path::new("/")),
            "{refused:?}"
        );
    }
}
