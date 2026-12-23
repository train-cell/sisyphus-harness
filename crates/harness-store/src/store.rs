//! The store as one value: its dependencies, the blob folder and the artifact folders.

use std::path::Path;
use std::sync::Arc;

use crate::artifacts::{ArtifactStore, RecoveryReport};
use crate::blobs::BlobStore;
use crate::clock::{Clock, IdSource};
use crate::error::StoreError;
use crate::fsx;
use crate::ports::{BlobIndex, Journal};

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
}

impl Store {
    /// Opens (and creates, with mode 0700) the store folders under `root`.
    pub fn open(root: &Path, deps: Deps) -> Result<Self, StoreError> {
        fsx::create_private_dir(root)?;
        let blobs = BlobStore::open(
            root.join("blobs"),
            Arc::clone(&deps.clock),
            Arc::clone(&deps.blob_index),
        )?;
        let artifacts = ArtifactStore::open(root.join("artifacts"), root.join("archives"), deps)?;
        Ok(Self { blobs, artifacts })
    }

    /// Recovery for the whole store: crash leftovers of blobs, then every open journal row.
    pub fn recover(&self) -> Result<RecoveryReport, StoreError> {
        let swept_blobs = self.blobs.sweep_temp()?;
        let mut report = self.artifacts.recover()?;
        report.swept_temp_files += swept_blobs;
        Ok(report)
    }
}
