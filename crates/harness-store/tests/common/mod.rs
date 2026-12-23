//! Helpers shared by the store's behavior tests. Every test works in its own temporary folder.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use file_journal::FileJournal;
use harness_protocol::canonical::{canonical_json, canonical_sha256};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactFile, ArtifactKind, ArtifactManifest, ArtifactOrigin, OriginKind, TrustRing,
};
use harness_protocol::contracts_generated::rpc_generated::{Id, RelPath, SemVer, Sha256, UtcTime};
use harness_store::{Clock, Deps, FixedClock, MemoryBlobIndex, RandomIds, Store, StoreError};
use serde_json::{Value, json};
use sha2::{Digest, Sha256 as Hasher};
use tempfile::TempDir;

pub mod file_index;
pub mod file_journal;

/// One store in one temporary folder, with a durable journal file and a fixed clock. The store is
/// open until [`Env::close`]. A second open of the same folder is refused while it is open.
pub struct Env {
    pub dir: TempDir,
    pub root: PathBuf,
    store: Option<Store>,
    pub journal: Arc<FileJournal>,
    pub index: Arc<MemoryBlobIndex>,
    pub clock: Arc<FixedClock>,
}

impl Env {
    pub fn new() -> Self {
        Self::with_clock(1_767_225_600)
    }

    pub fn with_clock(now: i64) -> Self {
        let dir = tempfile::tempdir().expect("temp folder");
        let root = dir.path().join("store");
        let clock = Arc::new(FixedClock::new(now));
        let opened = open_at(&root, Arc::clone(&clock) as Arc<dyn Clock>).expect("store opens");
        Self {
            dir,
            root,
            store: Some(opened.store),
            journal: opened.journal,
            index: opened.index,
            clock,
        }
    }

    /// The open store. Panics when the store is closed.
    pub fn store(&self) -> &Store {
        self.store.as_ref().expect("the store is open")
    }

    /// Closes the store, as a process exit would, so that the folder can be opened again.
    pub fn close(&mut self) {
        self.store = None;
    }

    /// Moves the open store out of the environment, for sharing it between threads.
    pub fn take_store(&mut self) -> Store {
        self.store.take().expect("the store is open")
    }

    /// Closes and opens the same folder again, as a restarted process would. The index starts empty.
    pub fn reopen(&mut self) {
        self.close();
        let opened = open_at(&self.root, Arc::clone(&self.clock) as Arc<dyn Clock>)
            .expect("the store reopens");
        self.store = Some(opened.store);
        self.journal = opened.journal;
        self.index = opened.index;
    }

    /// A folder for candidates, next to the store and not inside it.
    pub fn scratch(&self, name: &str) -> PathBuf {
        let path = self.dir.path().join("scratch").join(name);
        fs::create_dir_all(&path).expect("scratch folder");
        path
    }

    pub fn journal_path(&self) -> PathBuf {
        self.root.join("journal.jsonl")
    }
}

/// What [`open_at`] built: the store and the parts it was built from.
pub struct Opened {
    pub store: Store,
    pub journal: Arc<FileJournal>,
    pub index: Arc<MemoryBlobIndex>,
}

/// Opens a store at `root` with a durable journal, a memory blob index and random IDs.
pub fn open_at(root: &Path, clock: Arc<dyn Clock>) -> Result<Opened, StoreError> {
    let journal = Arc::new(FileJournal::open(root.join("journal.jsonl")).expect("journal"));
    let index = Arc::new(MemoryBlobIndex::default());
    let deps = Deps {
        clock,
        ids: Arc::new(RandomIds),
        journal: Arc::clone(&journal) as Arc<dyn harness_store::Journal>,
        blob_index: Arc::clone(&index) as Arc<dyn harness_store::BlobIndex>,
    };
    let store = Store::open(root, deps)?;
    Ok(Opened {
        store,
        journal,
        index,
    })
}

/// Sets the modification time of a file, in Unix seconds. Tests use it to make a file look old.
pub fn set_mtime(path: &Path, unix_secs: i64) {
    let file = fs::OpenOptions::new()
        .write(true)
        .open(path)
        .expect("file to date");
    let when = UNIX_EPOCH + Duration::from_secs(u64::try_from(unix_secs).expect("after 1970"));
    file.set_modified(when).expect("modification time");
}

/// One file of a candidate: its path, its bytes and whether it is executable.
pub struct Part<'a> {
    pub path: &'a str,
    pub bytes: &'a [u8],
    pub executable: bool,
}

pub fn part<'a>(path: &'a str, bytes: &'a [u8]) -> Part<'a> {
    Part {
        path,
        bytes,
        executable: false,
    }
}

pub fn exec_part<'a>(path: &'a str, bytes: &'a [u8]) -> Part<'a> {
    Part {
        path,
        bytes,
        executable: true,
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Hasher::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The digest of a version, computed here from the spec: canonical SHA-256 of the sorted file list.
pub fn spec_digest(files: &[ArtifactFile]) -> String {
    let mut sorted = files.to_vec();
    sorted.sort_by(|a, b| a.path.0.cmp(&b.path.0));
    let list: Value = Value::Array(
        sorted
            .iter()
            .map(|file| {
                json!({
                    "path": file.path.0,
                    "sha256": file.sha256.0,
                    "bytes": file.bytes,
                    "executable": file.executable,
                })
            })
            .collect(),
    );
    canonical_sha256(&list)
}

/// The file entries of a set of parts, with their spec digests.
pub fn files_of(parts: &[Part<'_>]) -> Vec<ArtifactFile> {
    parts
        .iter()
        .map(|part| ArtifactFile {
            path: RelPath(part.path.to_string()),
            sha256: Sha256(sha256_hex(part.bytes)),
            bytes: i64::try_from(part.bytes.len()).expect("small test file"),
            executable: part.executable,
        })
        .collect()
}

/// Writes the parts into `dir` (executables get the owner execute bit) and returns a manifest for them.
pub fn write_candidate(
    dir: &Path,
    artifact: &str,
    kind: ArtifactKind,
    ring: TrustRing,
    previous: Option<&str>,
    parts: &[Part<'_>],
) -> ArtifactManifest {
    for part in parts {
        let target = dir.join(part.path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).expect("candidate folder");
        }
        fs::write(&target, part.bytes).expect("candidate file");
        let mode = if part.executable { 0o755 } else { 0o644 };
        fs::set_permissions(&target, fs::Permissions::from_mode(mode)).expect("candidate mode");
    }
    manifest_for(artifact, kind, ring, previous, &files_of(parts))
}

pub fn manifest_for(
    artifact: &str,
    kind: ArtifactKind,
    ring: TrustRing,
    previous: Option<&str>,
    files: &[ArtifactFile],
) -> ArtifactManifest {
    let digest = spec_digest(files);
    ArtifactManifest {
        artifact_id: Id(artifact.to_string()),
        kind,
        ring,
        version: SemVer("1.0.0".to_string()),
        sha256: Sha256(digest),
        origin: ArtifactOrigin {
            kind: OriginKind::Human,
            reference: "human-edit".to_string(),
            license: None,
        },
        previous_version: previous.map(|_| SemVer("0.9.0".to_string())),
        previous_sha256: previous.map(|digest| Sha256(digest.to_string())),
        files: files.to_vec(),
    }
}

/// Every entry below `root`: relative path, kind, mode and content digest, as one SHA-256.
/// Two trees with the same fingerprint have the same names, bytes and permissions.
pub fn tree_fingerprint(root: &Path) -> String {
    let mut lines = Vec::new();
    collect(root, "", &mut lines);
    lines.sort();
    let mut hasher = Hasher::new();
    for line in lines {
        hasher.update(line.as_bytes());
        hasher.update(b"\n");
    }
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn collect(dir: &Path, prefix: &str, lines: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("readable folder") {
        let entry = entry.expect("entry");
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let meta = fs::symlink_metadata(entry.path()).expect("metadata");
        let mode = meta.permissions().mode() & 0o7777;
        if meta.is_dir() {
            lines.push(format!("dir\t{path}\t{mode:o}"));
            collect(&entry.path(), &path, lines);
        } else {
            let bytes = fs::read(entry.path()).expect("file");
            lines.push(format!("file\t{path}\t{mode:o}\t{}", sha256_hex(&bytes)));
        }
    }
}

/// The fingerprint a live folder must have for a version: canonical modes for its executable flags.
pub fn expected_live_fingerprint(files: &[(&str, &[u8], bool)], scratch: &Path) -> String {
    let folder = scratch.join("expected-live");
    let _ = fs::remove_dir_all(&folder);
    for (path, bytes, executable) in files {
        let target = folder.join(path);
        fs::create_dir_all(target.parent().expect("parent")).expect("folder");
        fs::write(&target, bytes).expect("file");
        let mode = if *executable { 0o755 } else { 0o644 };
        fs::set_permissions(&target, fs::Permissions::from_mode(mode)).expect("mode");
    }
    let print = tree_fingerprint(&folder);
    fs::remove_dir_all(&folder).expect("cleanup");
    print
}

pub fn utc_at(now: i64) -> UtcTime {
    UtcTime(harness_store::clock::utc_text(now))
}

pub fn canonical(value: &Value) -> String {
    canonical_json(value)
}

pub fn options(project: &str, limit: u64) -> harness_store::PutOptions<'_> {
    harness_store::PutOptions {
        project,
        retention: harness_store::RetentionClass::Session,
        limit,
    }
}

pub fn live_dir(root: &Path, artifact: &str) -> PathBuf {
    root.join("artifacts").join(artifact).join("live")
}

pub fn artifact_dir(root: &Path, artifact: &str) -> PathBuf {
    root.join("artifacts").join(artifact)
}

pub fn read_pointer(root: &Path, artifact: &str) -> String {
    fs::read_to_string(artifact_dir(root, artifact).join("current"))
        .expect("pointer")
        .trim_end()
        .to_string()
}

/// Every file of a folder, recursively, as names relative to it.
pub fn names_below(root: &Path) -> Vec<String> {
    let mut names = Vec::new();
    collect_names(root, "", &mut names);
    names.sort();
    names
}

fn collect_names(dir: &Path, prefix: &str, names: &mut Vec<String>) {
    if !dir.is_dir() {
        return;
    }
    for entry in fs::read_dir(dir).expect("folder") {
        let entry = entry.expect("entry");
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        names.push(path.clone());
        if entry.path().is_dir() {
            collect_names(&entry.path(), &path, names);
        }
    }
}
