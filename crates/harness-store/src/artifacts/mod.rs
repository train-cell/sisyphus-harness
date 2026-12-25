//! Artifact versions: stage, list and read them; promote and roll back the pointer; drift; archive.
//!
//! Layout under the artifact folder (decision 0002):
//! `versions/<sha256>/` immutable files, `manifests/<sha256>.json` the manifest of a version,
//! `current` the pointer file with the active digest, `live/` the files the runtime reads (a copy of
//! the active version, the only place a person may change something), and `drift/` the copies of
//! changes a person made before the store overwrote them.

mod archive;
mod change;
mod drift;
mod head;
mod key;
mod manifest;
mod recover;
mod rights;
mod ring;
mod swap;
mod tree;

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use harness_protocol::contracts_generated::artifact_generated::ArtifactManifest;
use harness_protocol::contracts_generated::rpc_generated::RelPath;
use harness_protocol::decode;
use harness_protocol::error::ContractError;
use nix::fcntl::{Flock, FlockArg};

use crate::error::{ErrorCode, StoreError, lock};
use crate::fsx::{self, PRIVATE_FILE};
use crate::hash::is_digest;
use crate::names::{check_distinct, is_id, safe_relative_path};
use crate::store::Deps;

pub use archive::OrganState;
pub use change::{Change, asked_by};
use change::{Part, Parts};
pub use drift::DriftReport;
pub use recover::{RecoveryAction, RecoveryEntry, RecoveryReport};
pub use ring::{effective_ring, rank, stricter};
pub use swap::{PromotionReceipt, RollbackPlan, nothing_digest};

/// Whether a version is stored (see `ArtifactStore::staged_state`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StagedState {
    Absent,
    Complete,
    Partial,
}

use tree::{canonical_mode, make_dirs, resolve_inside, scan, version_digest};

const LOCKS_DIR: &str = ".locks";
/// The file in the folder of an artifact that names its active version.
const POINTER: &str = "current";
pub(super) const MAX_MANIFEST_BYTES: usize = 4 * 1024 * 1024;

/// The artifact part of the store. One value serves all threads; each artifact has its own lock.
pub struct ArtifactStore {
    root: PathBuf,
    archives: PathBuf,
    deps: Deps,
    locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

pub(super) fn invalid(message: &str) -> StoreError {
    StoreError::new(ErrorCode::InvalidInput, message)
}

pub(super) fn corrupt(message: &str) -> StoreError {
    StoreError::new(ErrorCode::ArtifactCorrupt, message)
}

pub(super) fn contract_refusal(error: ContractError) -> StoreError {
    StoreError::new(
        ErrorCode::InvalidInput,
        format!(
            "the manifest is refused: {} at {:?}",
            error.code, error.path
        ),
    )
}

/// Refuses an artifact ID that is not safe as a folder name. A colon is refused too.
pub(crate) fn check_id(id: &str) -> Result<(), StoreError> {
    if is_id(id) && !id.contains(':') {
        Ok(())
    } else {
        Err(invalid("the artifact ID has the wrong form"))
    }
}

pub(crate) fn check_digest(digest: &str) -> Result<(), StoreError> {
    if is_digest(digest) {
        Ok(())
    } else {
        Err(invalid("a digest is 64 lower-case hex characters"))
    }
}

impl ArtifactStore {
    /// Opens the artifact folders, creating them with mode 0700 when they do not exist.
    pub fn open(root: PathBuf, archives: PathBuf, deps: Deps) -> Result<Self, StoreError> {
        fsx::create_private_dir(&root)?;
        fsx::create_private_dir(&archives)?;
        fsx::create_private_dir(&root.join(LOCKS_DIR))?;
        Ok(Self {
            root,
            archives,
            deps,
            locks: Mutex::new(HashMap::new()),
        })
    }

    pub(crate) fn artifact_dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    pub(crate) fn versions_dir(&self, id: &str) -> PathBuf {
        self.artifact_dir(id).join("versions")
    }

    pub(crate) fn version_dir(&self, id: &str, digest: &str) -> PathBuf {
        self.versions_dir(id).join(digest)
    }

    pub(crate) fn manifests_dir(&self, id: &str) -> PathBuf {
        self.artifact_dir(id).join("manifests")
    }

    pub(crate) fn pointer_path(&self, id: &str) -> PathBuf {
        self.artifact_dir(id).join(POINTER)
    }

    pub(crate) fn live_dir(&self, id: &str) -> PathBuf {
        self.artifact_dir(id).join("live")
    }

    pub(crate) fn drift_dir(&self, id: &str) -> PathBuf {
        self.artifact_dir(id).join("drift")
    }

    pub(crate) fn archives_dir(&self) -> &Path {
        &self.archives
    }

    pub(crate) fn archived_dir(&self, id: &str) -> PathBuf {
        self.archives.join(id)
    }

    /// The inventory lies beside the archived folders. No ID begins with a dot, so no artifact can have its name.
    pub(crate) fn inventory_path(&self, id: &str) -> PathBuf {
        self.archives.join(format!(".inventory-{id}.json"))
    }

    /// The sign that the owner turned this organ off, beside its inventory. It counts only while the organ is in the archive.
    pub(crate) fn off_path(&self, id: &str) -> PathBuf {
        self.archives.join(format!(".off-{id}"))
    }

    pub(crate) fn deps(&self) -> &Deps {
        &self.deps
    }

    /// Two IDs that differ only by case are one folder on the usual macOS disk, so the versions and the live files of
    /// two artifacts would mix. The second one is refused, on every disk and also while the first one is archived.
    fn refuse_twin(&self, id: &str) -> Result<(), StoreError> {
        for folder in [&self.root, &self.archives] {
            for entry in fs::read_dir(folder)? {
                let name = entry?.file_name().to_string_lossy().into_owned();
                if name != id && name.eq_ignore_ascii_case(id) {
                    return Err(StoreError::new(
                        ErrorCode::ArtifactPath,
                        "another artifact has an ID that differs only by case",
                    ));
                }
            }
        }
        Ok(())
    }

    /// A link in the place of the folder of an artifact, or of one of the folders in it that only this program writes, leads somewhere that
    /// belongs to somebody else. Nothing is written through it. The live folder is looked at by whoever switches it (`drift`).
    fn refuse_link(&self, id: &str) -> Result<(), StoreError> {
        let own = [
            self.artifact_dir(id),
            self.versions_dir(id),
            self.manifests_dir(id),
            self.drift_dir(id),
            self.archived_dir(id),
        ];
        for folder in own {
            let is_link = fs::symlink_metadata(&folder).is_ok_and(|meta| meta.is_symlink());
            if is_link {
                return Err(StoreError::new(
                    ErrorCode::ArtifactPath,
                    "a link stands in the place of a folder of this artifact",
                ));
            }
        }
        Ok(())
    }

    /// Runs `work` while holding the lock of one artifact: a thread lock first, then an exclusive
    /// file lock, so that another process of the same user waits as well.
    pub(crate) fn with_artifact<T>(
        &self,
        id: &str,
        work: impl FnOnce() -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        check_id(id)?;
        self.refuse_twin(id)?;
        self.refuse_link(id)?;
        let thread_lock = {
            let mut locks = lock(&self.locks);
            Arc::clone(
                locks
                    .entry(id.to_string())
                    .or_insert_with(|| Arc::new(Mutex::new(()))),
            )
        };
        let _in_process = lock(&thread_lock);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(PRIVATE_FILE)
            .open(self.root.join(LOCKS_DIR).join(format!("{id}.lock")))?;
        let _across = Flock::lock(file, FlockArg::LockExclusive)
            .map_err(|(_, errno)| StoreError::new(ErrorCode::Internal, format!("lock: {errno}")))?;
        work()
    }

    /// Stages a candidate: checks its files against the manifest, writes the immutable version folder
    /// named by the digest, and stores the manifest. Staging the same content again changes nothing.
    pub fn stage(
        &self,
        candidate: &Path,
        manifest: &ArtifactManifest,
    ) -> Result<String, StoreError> {
        let value = serde_json::to_value(manifest)
            .map_err(|_| invalid("the manifest cannot be encoded"))?;
        let mut checked: ArtifactManifest = decode(&value).map_err(contract_refusal)?;
        check_id(&checked.artifact_id.0)?;
        for file in &mut checked.files {
            file.path = RelPath(safe_relative_path(&file.path.0)?);
        }
        let listed: Vec<String> = checked
            .files
            .iter()
            .map(|file| file.path.0.clone())
            .collect();
        check_distinct(&listed)?;
        self.check_path_room(&checked.artifact_id.0, &checked.sha256.0, &listed)?;

        let mut on_disk: Vec<_> = scan(candidate)?.into_iter().map(|item| item.file).collect();
        let mut wanted = checked.files.clone();
        on_disk.sort_by(|a, b| a.path.0.cmp(&b.path.0));
        wanted.sort_by(|a, b| a.path.0.cmp(&b.path.0));
        let same_list = on_disk.len() == wanted.len()
            && on_disk.iter().zip(&wanted).all(|(found, listed)| {
                found.path == listed.path
                    && found.sha256 == listed.sha256
                    && found.bytes == listed.bytes
            });
        if !same_list {
            return Err(StoreError::new(
                ErrorCode::ManifestMismatch,
                "the candidate files do not match the manifest",
            ));
        }

        let mut shebang = Vec::new();
        for file in &checked.files {
            let source = resolve_inside(candidate, &file.path.0)?;
            let mut head = Vec::new();
            File::open(&source)?.take(2).read_to_end(&mut head)?;
            if head == b"#!" {
                shebang.push(file.path.0.clone());
            }
        }
        let needed = effective_ring(&checked, &shebang);
        if rank(checked.ring) < rank(needed) {
            return Err(StoreError::new(
                ErrorCode::RingTooLow,
                format!(
                    "declared ring {:?} is below the effective ring {:?}",
                    checked.ring, needed
                ),
            ));
        }

        let digest = version_digest(&checked.files);
        if digest != checked.sha256.0 {
            return Err(StoreError::new(
                ErrorCode::ManifestMismatch,
                "the manifest digest does not match its file list",
            ));
        }
        let id = checked.artifact_id.0.clone();
        self.with_artifact(&id, || self.store_version(candidate, &checked, &digest))
    }

    /// Refuses a path that is too long for the disk once it stands below the version folder, the deepest place that the
    /// store copies a file to. The limit of the system counts the byte that ends the text.
    fn check_path_room(&self, id: &str, digest: &str, paths: &[String]) -> Result<(), StoreError> {
        let limit = usize::try_from(nix::libc::PATH_MAX).unwrap_or(usize::MAX);
        let folder = self.version_dir(id, digest);
        let longest = paths
            .iter()
            .map(|path| folder.join(path).as_os_str().len())
            .max();
        if longest.is_some_and(|length| length >= limit) {
            return Err(StoreError::new(
                ErrorCode::ArtifactPath,
                "a path is too long for this disk",
            ));
        }
        Ok(())
    }

    fn store_version(
        &self,
        candidate: &Path,
        manifest: &ArtifactManifest,
        digest: &str,
    ) -> Result<String, StoreError> {
        let id = manifest.artifact_id.0.as_str();
        // A new version would make a second folder of the same artifact, and what the owner turned off would come back by another door.
        if fsx::exists_no_follow(&self.archived_dir(id)) {
            return Err(StoreError::new(
                ErrorCode::InvalidTransition,
                "the artifact is in the archive; bring it back first",
            ));
        }
        make_dirs(&self.versions_dir(id))?;
        if fsx::exists_no_follow(&self.version_dir(id, digest)) {
            self.check_version_tree(id, digest, manifest)?;
        } else {
            let staging = fsx::temp_name(&self.versions_dir(id), "staging");
            make_dirs(&staging)?;
            if let Err(error) = self.copy_into(candidate, &staging, manifest) {
                fsx::remove_tree_if_exists(&staging)?;
                return Err(error);
            }
            fs::rename(&staging, self.version_dir(id, digest))?;
            fsx::fsync_dir(&self.versions_dir(id))?;
        }
        if fsx::exists_no_follow(&self.manifest_path(id, digest)) {
            self.get_manifest(id, digest)?;
        } else {
            self.write_manifest(id, digest, manifest)?;
        }
        Ok(digest.to_string())
    }

    fn copy_into(
        &self,
        candidate: &Path,
        staging: &Path,
        manifest: &ArtifactManifest,
    ) -> Result<(), StoreError> {
        for file in &manifest.files {
            let source = resolve_inside(candidate, &file.path.0)?;
            let target = staging.join(&file.path.0);
            tree::copy_verified(
                &source,
                &target,
                file,
                canonical_mode(file.executable, true),
            )?;
        }
        let staged = scan(staging)?;
        let files: Vec<_> = staged.iter().map(|item| item.file.clone()).collect();
        if version_digest(&files) != version_digest(&manifest.files) {
            return Err(corrupt("the staged files do not give the digest"));
        }
        Ok(())
    }

    /// An existing version must hold exactly the files of the manifest, with the canonical modes.
    pub(crate) fn check_version_tree(
        &self,
        id: &str,
        digest: &str,
        manifest: &ArtifactManifest,
    ) -> Result<(), StoreError> {
        let found = scan(&self.version_dir(id, digest))?;
        let mut expected = manifest.files.clone();
        expected.sort_by(|a, b| a.path.0.cmp(&b.path.0));
        let same = found.len() == expected.len()
            && found.iter().zip(&expected).all(|(item, file)| {
                item.file == *file && item.mode == canonical_mode(file.executable, true)
            });
        if same && version_digest(&expected) == digest {
            Ok(())
        } else {
            Err(corrupt("an existing version does not match its digest"))
        }
    }

    /// Whether a version of `artifact_id` is stored: `Complete` when its folder and its manifest are both there and
    /// the folder holds exactly the manifest's files; `Absent` when neither is there; `Partial` otherwise.
    pub fn staged_state(&self, artifact_id: &str, digest: &str) -> Result<StagedState, StoreError> {
        check_id(artifact_id)?;
        check_digest(digest)?;
        let has_version = fs::symlink_metadata(self.version_dir(artifact_id, digest)).is_ok();
        let has_manifest = fs::symlink_metadata(self.manifest_path(artifact_id, digest)).is_ok();
        Ok(match (has_version, has_manifest) {
            (false, false) => StagedState::Absent,
            (true, true) => match self.get_manifest(artifact_id, digest) {
                Ok(manifest)
                    if self
                        .check_version_tree(artifact_id, digest, &manifest)
                        .is_ok() =>
                {
                    StagedState::Complete
                }
                _ => StagedState::Partial,
            },
            _ => StagedState::Partial,
        })
    }

    /// The artifact IDs that have a folder, sorted. A folder with another kind of name is not an artifact.
    pub fn list(&self) -> Result<Vec<String>, StoreError> {
        let mut ids = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_dir() && check_id(&name).is_ok() {
                ids.push(name);
            }
        }
        ids.sort();
        Ok(ids)
    }

    /// The ids of the archived organs, sorted. An archive is kept until the organ is restored or removed.
    pub fn archived(&self) -> Result<Vec<String>, StoreError> {
        if !self.archives_dir().is_dir() {
            return Ok(Vec::new());
        }
        let mut ids = Vec::new();
        for entry in fs::read_dir(self.archives_dir())? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_dir() && check_id(&name).is_ok() {
                ids.push(name);
            }
        }
        ids.sort();
        Ok(ids)
    }

    /// The digests of the stored versions of one artifact, sorted.
    pub fn versions(&self, artifact_id: &str) -> Result<Vec<String>, StoreError> {
        check_id(artifact_id)?;
        let folder = self.versions_dir(artifact_id);
        if !folder.is_dir() {
            return Ok(Vec::new());
        }
        let mut digests = Vec::new();
        for entry in fs::read_dir(folder)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if is_digest(&name) {
                digests.push(name);
            }
        }
        digests.sort();
        Ok(digests)
    }

    /// The active digest of an artifact, or `None` before its first promotion.
    pub fn current(&self, artifact_id: &str) -> Result<Option<String>, StoreError> {
        check_id(artifact_id)?;
        self.read_pointer(artifact_id)
    }

    /// The version that was active when the artifact was archived, and that is active again when it is restored.
    pub fn archived_version(&self, artifact_id: &str) -> Result<Option<String>, StoreError> {
        check_id(artifact_id)?;
        Self::pointer_in(&self.archived_dir(artifact_id).join(POINTER))
    }

    pub(crate) fn read_pointer(&self, id: &str) -> Result<Option<String>, StoreError> {
        Self::pointer_in(&self.pointer_path(id))
    }

    fn pointer_in(path: &Path) -> Result<Option<String>, StoreError> {
        match fs::read_to_string(path) {
            Ok(text) => {
                let digest = text.strip_suffix('\n').unwrap_or(&text);
                if is_digest(digest) {
                    Ok(Some(digest.to_string()))
                } else {
                    Err(corrupt("the pointer file is damaged"))
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn write_pointer(&self, id: &str, digest: &str) -> Result<(), StoreError> {
        fsx::atomic_write(
            &self.pointer_path(id),
            format!("{digest}\n").as_bytes(),
            PRIVATE_FILE,
        )
    }

    /// The artifact has no active version from here on.
    pub(crate) fn remove_pointer(&self, id: &str) -> Result<(), StoreError> {
        fsx::remove_file_if_exists(&self.pointer_path(id))?;
        fsx::fsync_dir(&self.artifact_dir(id))
    }

    /// Journal rows of one artifact that are not finished yet.
    pub(crate) fn open_rows(
        &self,
        id: &str,
    ) -> Result<
        Vec<harness_protocol::contracts_generated::artifact_generated::PromotionJournal>,
        StoreError,
    > {
        Ok(self
            .deps
            .journal
            .list_open()?
            .into_iter()
            .filter(|row| row.artifact_id.0 == id)
            .collect())
    }

    /// Removes a version that nothing refers to. Refused for the current version, for a version named
    /// by an open journal row, and for a version that a later manifest names as its previous version.
    pub fn remove_version(&self, artifact_id: &str, digest: &str) -> Result<(), StoreError> {
        check_id(artifact_id)?;
        check_digest(digest)?;
        self.with_artifact(artifact_id, || {
            if !fsx::exists_no_follow(&self.version_dir(artifact_id, digest)) {
                return Err(StoreError::new(
                    ErrorCode::NotFound,
                    "no version with this digest",
                ));
            }
            if self.read_pointer(artifact_id)?.as_deref() == Some(digest) {
                return Err(StoreError::new(
                    ErrorCode::InvalidTransition,
                    "the current version cannot be removed",
                ));
            }
            let referenced = self.open_rows(artifact_id)?.iter().any(|row| {
                row.new_sha256.0 == digest
                    || row.old_sha256.as_ref().is_some_and(|old| old.0 == digest)
            });
            if referenced {
                return Err(StoreError::new(
                    ErrorCode::ReconcileRequired,
                    "an open journal row names this version",
                ));
            }
            if self.named_as_previous(artifact_id, digest)? {
                return Err(StoreError::new(
                    ErrorCode::InvalidTransition,
                    "a later version names this one as its previous",
                ));
            }
            fsx::remove_tree_if_exists(&self.version_dir(artifact_id, digest))?;
            fsx::remove_file_if_exists(&self.manifest_path(artifact_id, digest))?;
            fsx::fsync_dir(&self.versions_dir(artifact_id))
        })
    }

    fn named_as_previous(&self, id: &str, digest: &str) -> Result<bool, StoreError> {
        let folder = self.manifests_dir(id);
        if !folder.is_dir() {
            return Ok(false);
        }
        for entry in fs::read_dir(folder)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            let Some(other) = name.strip_suffix(".json") else {
                continue;
            };
            if !is_digest(other) {
                continue;
            }
            let manifest = self.read_manifest(id, other)?;
            if manifest
                .previous_sha256
                .as_ref()
                .is_some_and(|previous| previous.0 == digest)
            {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
