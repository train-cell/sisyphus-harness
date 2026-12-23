//! Manifests of stored versions and reads of their files. Every read checks the digest again, so a
//! changed file is refused rather than served.

use std::fs;
use std::path::PathBuf;

use harness_protocol::canonical::canonical_json;
use harness_protocol::contracts_generated::artifact_generated::ArtifactManifest;
use harness_protocol::{decode, parse_strict};

use super::tree::{make_dirs, resolve_inside, version_digest};
use super::{ArtifactStore, MAX_MANIFEST_BYTES, check_digest, check_id, corrupt, invalid};
use crate::error::{ErrorCode, StoreError};
use crate::fsx::{self, PRIVATE_FILE};
use crate::hash::sha256_hex;
use crate::names::safe_relative_path;

impl ArtifactStore {
    pub(super) fn manifest_path(&self, id: &str, digest: &str) -> PathBuf {
        self.manifests_dir(id).join(format!("{digest}.json"))
    }

    pub(super) fn write_manifest(
        &self,
        id: &str,
        digest: &str,
        manifest: &ArtifactManifest,
    ) -> Result<(), StoreError> {
        make_dirs(&self.manifests_dir(id))?;
        let value = serde_json::to_value(manifest)
            .map_err(|_| invalid("the manifest cannot be encoded"))?;
        let text = canonical_json(&value);
        fsx::atomic_write(
            &self.manifest_path(id, digest),
            text.as_bytes(),
            PRIVATE_FILE,
        )?;
        fsx::fsync_dir(&self.manifests_dir(id))
    }

    /// Reads a manifest and checks it: its digest must be the requested one.
    pub(super) fn read_manifest(
        &self,
        id: &str,
        digest: &str,
    ) -> Result<ArtifactManifest, StoreError> {
        let text = match fs::read_to_string(self.manifest_path(id, digest)) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(StoreError::new(
                    ErrorCode::NotFound,
                    "no manifest with this digest",
                ));
            }
            Err(error) => return Err(error.into()),
        };
        let value = parse_strict(&text, MAX_MANIFEST_BYTES)
            .map_err(|_| corrupt("a manifest is damaged"))?;
        let manifest: ArtifactManifest =
            decode(&value).map_err(|_| corrupt("a manifest is damaged"))?;
        if manifest.sha256.0 != digest || version_digest(&manifest.files) != digest {
            return Err(corrupt("a manifest does not match its digest"));
        }
        Ok(manifest)
    }

    /// The manifest of one version, checked against its digest.
    pub fn get_manifest(
        &self,
        artifact_id: &str,
        digest: &str,
    ) -> Result<ArtifactManifest, StoreError> {
        check_id(artifact_id)?;
        check_digest(digest)?;
        self.read_manifest(artifact_id, digest)
    }

    /// The bytes of one file of a version. The file's digest and length are checked first.
    pub fn read_file(
        &self,
        artifact_id: &str,
        digest: &str,
        path: &str,
    ) -> Result<Vec<u8>, StoreError> {
        let manifest = self.get_manifest(artifact_id, digest)?;
        let clean = safe_relative_path(path)?;
        let listed = manifest
            .files
            .iter()
            .find(|file| file.path.0 == clean)
            .ok_or_else(|| StoreError::new(ErrorCode::NotFound, "the version has no such file"))?;
        let source = resolve_inside(&self.version_dir(artifact_id, digest), &clean)?;
        // The file is read once, so the bytes that are checked are the bytes that are returned.
        let bytes = fs::read(source)?;
        if sha256_hex(&bytes) != listed.sha256.0
            || i64::try_from(bytes.len()).ok() != Some(listed.bytes)
        {
            return Err(corrupt("a file of the version does not match its digest"));
        }
        Ok(bytes)
    }
}
