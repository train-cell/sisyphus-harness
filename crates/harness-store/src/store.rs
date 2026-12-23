//! The store as one value: its dependencies, the blob folder and the artifact folders.

use std::fs::{File, OpenOptions};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::Arc;

use nix::errno::Errno;
use nix::fcntl::{Flock, FlockArg};

use crate::artifacts::{ArtifactStore, RecoveryReport};
use crate::blobs::BlobStore;
use crate::clock::{Clock, IdSource};
use crate::error::{ErrorCode, StoreError};
use crate::fsx;
use crate::ports::{BlobIndex, Journal};

/// The lock file in the store folder. Its lock is held for as long as the [`Store`] lives.
const LOCK_FILE: &str = "store.lock";

/// What the store needs from outside: the clock, IDs, the journal and the blob index.
#[derive(Clone)]
pub struct Deps {
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdSource>,
    pub journal: Arc<dyn Journal>,
    pub blob_index: Arc<dyn BlobIndex>,
}

/// The store folder `$APP_HOME/store`: `blobs/`, `artifacts/` and `archives/`.
pub struct Store {
    pub blobs: BlobStore,
    pub artifacts: ArtifactStore,
    /// The exclusive lock on the store folder. Dropping the store releases it.
    _lock: Flock<File>,
}

/// Takes the exclusive lock of the store folder without waiting. A lock held by another open store
/// is refused with `ERR_LOCKED`.
fn take_lock(root: &Path) -> Result<Flock<File>, StoreError> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(fsx::PRIVATE_FILE)
        .open(root.join(LOCK_FILE))?;
    Flock::lock(file, FlockArg::LockExclusiveNonblock).map_err(|(_, errno)| {
        if errno == Errno::EWOULDBLOCK {
            StoreError::new(
                ErrorCode::Locked,
                "the store is already open: only the kernel opens a store",
            )
        } else {
            StoreError::new(
                ErrorCode::Internal,
                format!("the store lock failed: {errno}"),
            )
        }
    })
}

impl Store {
    /// Opens (and creates, with mode 0700) the store folders under `root`. Fails with `ERR_LOCKED`
    /// while another open store holds the folder.
    pub fn open(root: &Path, deps: Deps) -> Result<Self, StoreError> {
        fsx::create_private_dir(root)?;
        let lock = take_lock(root)?;
        let blobs = BlobStore::open(
            root.join("blobs"),
            Arc::clone(&deps.clock),
            Arc::clone(&deps.blob_index),
        )?;
        let artifacts = ArtifactStore::open(root.join("artifacts"), root.join("archives"), deps)?;
        Ok(Self {
            blobs,
            artifacts,
            _lock: lock,
        })
    }

    /// Recovery for the whole store: crash leftovers of blobs, then every open journal row.
    pub fn recover(&self) -> Result<RecoveryReport, StoreError> {
        let swept_blobs = self.blobs.sweep_temp()?;
        let mut report = self.artifacts.recover()?;
        report.swept_temp_files += swept_blobs;
        Ok(report)
    }
}
