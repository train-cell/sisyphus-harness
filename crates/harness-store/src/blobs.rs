//! Blob files: `store/blobs/<sha256>`, written once, mode 0600 (plan Appendix A, decision 0002).
//!
//! A blob is written to a temporary file in the same folder, given to the drive, renamed to its digest and the
//! folder is flushed, which waits for the drive. Every project that stores the same bytes may read them; every
//! read checks the digest again and the right of the caller, also when the caller already knows the digest.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use harness_protocol::contracts_generated::artifact_generated::BlobRef;
use nix::errno::Errno;
use nix::fcntl::OFlag;
use sha2::{Digest, Sha256};

use crate::clock::Clock;
use crate::error::{ErrorCode, StoreError, lock};
use crate::fault;
use crate::fsx::{self, PRIVATE_FILE};
use crate::hash::{is_digest, sha256_file, sha256_stream, to_hex};
use crate::names::is_id;
use crate::ports::{BlobIndex, BlobRow, RetentionClass};

/// Most bytes one range read returns: the protocol allows 4 MiB per line.
pub const MAX_RANGE_BYTES: u64 = 4 * 1024 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;

/// What a put needs besides the bytes.
#[derive(Debug, Clone, Copy)]
pub struct PutOptions<'a> {
    /// The project that owns the blob. Other projects cannot read it.
    pub project: &'a str,
    pub retention: RetentionClass,
    /// The largest size in bytes that is accepted. Larger input is refused while it streams.
    pub limit: u64,
}

/// A written file that has no name yet.
struct TempBlob {
    path: PathBuf,
    sha256: String,
    bytes: u64,
}

/// A range of a blob, with the size of the whole blob.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RangeRead {
    pub total: u64,
    pub bytes: Vec<u8>,
}

/// The blob files of one store folder, with their rows in the index.
pub struct BlobStore {
    root: PathBuf,
    clock: Arc<dyn Clock>,
    index: Arc<dyn BlobIndex>,
    guard: Mutex<()>,
}

fn check_project(project: &str) -> Result<(), StoreError> {
    if is_id(project) {
        Ok(())
    } else {
        Err(StoreError::new(
            ErrorCode::InvalidInput,
            "the project ID has the wrong form",
        ))
    }
}

fn check_digest(digest: &str) -> Result<(), StoreError> {
    if is_digest(digest) {
        Ok(())
    } else {
        Err(StoreError::new(
            ErrorCode::InvalidInput,
            "a digest is 64 lower-case hex characters",
        ))
    }
}

fn corrupt(detail: &str) -> StoreError {
    StoreError::new(ErrorCode::BlobCorrupt, detail)
}

/// A file time as Unix seconds. A time before 1970 or out of range is an internal error.
fn unix_seconds(time: SystemTime) -> Result<i64, StoreError> {
    let secs = time
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StoreError::new(ErrorCode::Internal, "a file time is before 1970"))?
        .as_secs();
    i64::try_from(secs)
        .map_err(|_| StoreError::new(ErrorCode::Internal, "a file time is out of range"))
}

/// Copies the reader into the file, one chunk at a time, and hashes what was written.
fn copy_in<R, W>(
    reader: &mut R,
    file: &mut File,
    limit: u64,
    write: &mut W,
) -> Result<(String, u64), StoreError>
where
    R: Read,
    W: FnMut(&mut File, &[u8]) -> io::Result<()>,
{
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; CHUNK_BYTES];
    let mut total: u64 = 0;
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        total += read as u64;
        if total > limit {
            return Err(StoreError::new(
                ErrorCode::BlobTooLarge,
                format!("a blob is over the limit of {limit} bytes"),
            ));
        }
        write(file, &buffer[..read])?;
        hasher.update(&buffer[..read]);
    }
    Ok((to_hex(&hasher.finalize()), total))
}

impl BlobStore {
    /// Opens the blob folder, creating it with mode 0700 when it does not exist.
    pub fn open(
        root: PathBuf,
        clock: Arc<dyn Clock>,
        index: Arc<dyn BlobIndex>,
    ) -> Result<Self, StoreError> {
        fsx::create_private_dir(&root)?;
        Ok(Self {
            root,
            clock,
            index,
            guard: Mutex::new(()),
        })
    }

    /// Stores the bytes of `reader` and returns their SHA-256.
    pub fn put(&self, reader: impl Read, options: &PutOptions<'_>) -> Result<String, StoreError> {
        self.put_through(reader, options, |file, chunk| file.write_all(chunk))
    }

    /// Like [`put`](Self::put), but every chunk goes through `write`. A test passes a writer that
    /// fails the way a full disk does, to see that nothing partial is left behind.
    pub fn put_through<R, W>(
        &self,
        reader: R,
        options: &PutOptions<'_>,
        write: W,
    ) -> Result<String, StoreError>
    where
        R: Read,
        W: FnMut(&mut File, &[u8]) -> io::Result<()>,
    {
        self.place(reader, options, write, |new| {
            match self.index.get_blob(&new.sha256)? {
                // A new row also gives its project the right to read it.
                None => self.index.insert_blob(new)?,
                Some(_) => {
                    // Another project stores the same bytes: it may read them, and the longer class wins.
                    self.index.raise_retention(&new.sha256, new.retention)?;
                    self.index
                        .grant_access(&new.sha256, &new.project_id, new.created_at)?;
                }
            }
            Ok(new.sha256.clone())
        })
    }

    /// Stores the bytes of `reader`, and lets the caller write their row: `keep` gets the row to write. So the row can
    /// be written in one transaction with the record that names the content. `keep` runs while the store holds its
    /// lock, so a cleanup never sees the file without its row.
    pub fn put_with<T, E>(
        &self,
        reader: impl Read,
        options: &PutOptions<'_>,
        keep: impl FnOnce(&BlobRow) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<StoreError>,
    {
        self.place(reader, options, |file, chunk| file.write_all(chunk), keep)
    }

    /// `put_with` for several contents and one act of the caller. Their rows and the record that names them are kept
    /// together or not at all, and the folder is flushed once for all of them. `keep` gets the rows in the same order.
    pub fn put_all_with<T, E>(
        &self,
        contents: &[&[u8]],
        options: &PutOptions<'_>,
        keep: impl FnOnce(&[BlobRow]) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<StoreError>,
    {
        let mut temps = Vec::with_capacity(contents.len());
        for content in contents {
            let mut write = |file: &mut File, chunk: &[u8]| file.write_all(chunk);
            match self.write_temp(&mut io::Cursor::new(content), options, &mut write) {
                Ok(temp) => temps.push(temp),
                Err(error) => {
                    for temp in &temps {
                        // intentionally ignored: the caller hears why the put failed, and the next start sweeps what stays
                        let _ = fsx::remove_file_if_exists(&temp.path);
                    }
                    return Err(error.into());
                }
            }
        }
        self.name_and_keep(&temps, options, keep)
    }

    fn place<T, E>(
        &self,
        mut reader: impl Read,
        options: &PutOptions<'_>,
        mut write: impl FnMut(&mut File, &[u8]) -> io::Result<()>,
        keep: impl FnOnce(&BlobRow) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<StoreError>,
    {
        let temp = self.write_temp(&mut reader, options, &mut write)?;
        self.name_and_keep(&[temp], options, |rows| keep(&rows[0]))
    }

    /// Gives written files their names, flushes the folder and lets the caller write their rows.
    fn name_and_keep<T, E>(
        &self,
        temps: &[TempBlob],
        options: &PutOptions<'_>,
        keep: impl FnOnce(&[BlobRow]) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<StoreError>,
    {
        fault::point("store.blob.after_write");
        // The guard covers the rename and the row, so a reclaim never sees a finished file without
        // its row while this put is still running.
        let _guard = lock(&self.guard);
        let kept = self.rename_in(temps).map_err(E::from).and_then(|()| {
            fault::point("store.blob.after_rename");
            let rows: Vec<BlobRow> = temps
                .iter()
                .map(|temp| BlobRow {
                    sha256: temp.sha256.clone(),
                    project_id: options.project.to_string(),
                    bytes: temp.bytes,
                    retention: options.retention,
                    created_at: self.clock.now_unix(),
                })
                .collect();
            keep(&rows)
        });
        if kept.is_err() {
            // Without a row nothing knows the file. On a low disk every refused try would leave one more. One file that stays is no
            // reason to leave the others.
            for temp in temps {
                // intentionally ignored: the caller hears why the put was refused, and the next start sweeps what stays
                let _ = fsx::remove_file_if_exists(&temp.path);
                if matches!(self.index.get_blob(&temp.sha256), Ok(None)) {
                    // intentionally ignored: the caller hears why the put was refused, and the next reclaim takes what stays
                    let _ = fsx::remove_file_if_exists(&self.root.join(&temp.sha256));
                }
            }
        }
        kept
    }

    /// Writes the bytes to a temporary file and gives it to the drive. The flush of the folder waits for the drive.
    fn write_temp(
        &self,
        reader: &mut impl Read,
        options: &PutOptions<'_>,
        write: &mut impl FnMut(&mut File, &[u8]) -> io::Result<()>,
    ) -> Result<TempBlob, StoreError> {
        check_project(options.project)?;
        let temp = fsx::temp_name(&self.root, "blob");
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(PRIVATE_FILE)
            .open(&temp)?;
        let written = copy_in(reader, &mut file, options.limit, write)
            .and_then(|done| fsx::hand_over(&file).map(|()| done));
        match written {
            Ok((sha256, bytes)) => Ok(TempBlob {
                path: temp,
                sha256,
                bytes,
            }),
            Err(error) => {
                fsx::remove_file_if_exists(&temp)?;
                Err(error)
            }
        }
    }

    /// Gives the temporary files their names. The same content twice is one file: the new copy is dropped. Then the
    /// folder is flushed once. That waits for the drive, which also persists every file that was given to it before
    /// (`F_FULLFSYNC` in fcntl(2)), so all of the files are there for good before a row names one of them.
    fn rename_in(&self, temps: &[TempBlob]) -> Result<(), StoreError> {
        for temp in temps {
            let target = self.root.join(&temp.sha256);
            if self.is_intact(&target, &temp.sha256, temp.bytes)? {
                fsx::remove_file_if_exists(&temp.path)?;
            } else {
                fs::rename(&temp.path, target)?;
            }
        }
        // Also when nothing got a new name: whoever wrote the file before may have died before this step.
        fsx::fsync_dir(&self.root)
    }

    /// True when the file of a digest exists, is a regular file and has the digest and length.
    fn is_intact(&self, path: &Path, digest: &str, bytes: u64) -> Result<bool, StoreError> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        if !meta.is_file() {
            return Ok(false);
        }
        let (actual, length) = sha256_file(path)?;
        Ok(actual == digest && length == bytes)
    }

    /// The row of a digest, for a caller of `project`. An unknown digest and a blob the project may not
    /// read give the same answer, so nobody learns what others have stored.
    fn visible_row(&self, digest: &str, project: &str) -> Result<BlobRow, StoreError> {
        check_digest(digest)?;
        check_project(project)?;
        let hidden = || {
            StoreError::new(
                ErrorCode::NotFound,
                "no blob with this digest for this project",
            )
        };
        let row = self.index.get_blob(digest)?.ok_or_else(hidden)?;
        if self.index.has_access(digest, project)? {
            Ok(row)
        } else {
            Err(hidden())
        }
    }

    /// Opens a blob file for reading. The link is not followed, and what is opened must be a regular
    /// file. A missing file or a link is damage. The open does not wait, because a pipe at the path would hold it.
    fn open_blob(&self, digest: &str) -> Result<File, StoreError> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
            .open(self.root.join(digest))
            .map_err(|error| match error.kind() {
                io::ErrorKind::NotFound => corrupt("an indexed blob is missing from the disk"),
                _ if error.raw_os_error() == Some(Errno::ELOOP as i32) => {
                    corrupt("an indexed blob is a link")
                }
                _ => error.into(),
            })?;
        if !file.metadata()?.is_file() {
            return Err(corrupt("an indexed blob is not a regular file"));
        }
        Ok(file)
    }

    /// The bytes of a blob. The file is read once through one open handle, and the digest and the size
    /// are checked on exactly the bytes that are returned.
    pub fn get(&self, digest: &str, project: &str) -> Result<Vec<u8>, StoreError> {
        let row = self.visible_row(digest, project)?;
        let mut file = self.open_blob(digest)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let actual = to_hex(&Sha256::digest(&bytes));
        if actual != digest || bytes.len() as u64 != row.bytes {
            return Err(corrupt("a blob does not match its digest or its size"));
        }
        Ok(bytes)
    }

    /// A range of a blob, at most [`MAX_RANGE_BYTES`] long. One open handle serves both steps: the whole
    /// blob is hashed through it, then the range is read from the same handle. A file swapped on the
    /// disk after the open cannot be served.
    pub fn read_range(
        &self,
        digest: &str,
        project: &str,
        offset: u64,
        length: u64,
    ) -> Result<RangeRead, StoreError> {
        let row = self.visible_row(digest, project)?;
        let mut file = self.open_blob(digest)?;
        let (actual, size) = sha256_stream(&mut file)?;
        if actual != digest || size != row.bytes {
            return Err(corrupt("a blob does not match its digest or its size"));
        }
        if offset > row.bytes {
            return Err(StoreError::new(
                ErrorCode::InvalidInput,
                "the offset is past the end",
            ));
        }
        let wanted = length.min(MAX_RANGE_BYTES).min(row.bytes - offset);
        let size = usize::try_from(wanted)
            .map_err(|_| StoreError::new(ErrorCode::Internal, "a range does not fit in memory"))?;
        let mut bytes = vec![0u8; size];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut bytes)?;
        Ok(RangeRead {
            total: row.bytes,
            bytes,
        })
    }

    /// Adds a reference from an owner (a run, an artifact version and so on) to a blob.
    pub fn add_reference(&self, digest: &str, reference: &BlobRef) -> Result<(), StoreError> {
        check_digest(digest)?;
        let _guard = lock(&self.guard);
        self.index.add_reference(digest, reference)
    }

    /// Removes a reference. The blob stays until [`reclaim`](Self::reclaim) finds it unreferenced.
    pub fn drop_reference(&self, digest: &str, reference: &BlobRef) -> Result<(), StoreError> {
        check_digest(digest)?;
        let _guard = lock(&self.guard);
        self.index.drop_reference(digest, reference)
    }

    /// Takes the blobs that nobody references and nobody stored since the grace period began. The index
    /// deletes their rows and their rights in one step. Then their files are deleted, and so are the
    /// files that have no row and are that old. A crash after the first step leaves files with no row,
    /// which a later cleanup removes. Returns the digests removed.
    pub fn reclaim(&self, grace_seconds: i64) -> Result<Vec<String>, StoreError> {
        let _guard = lock(&self.guard);
        let cutoff = self.clock.now_unix().saturating_sub(grace_seconds);
        let taken = self.index.take_unreferenced(cutoff)?;
        fault::point("store.blob.after_take");
        for digest in &taken {
            fsx::remove_file_if_exists(&self.root.join(digest))?;
        }
        let mut reclaimed = taken;
        for digest in self.orphan_files(cutoff)? {
            fsx::remove_file_if_exists(&self.root.join(&digest))?;
            reclaimed.push(digest);
        }
        Ok(reclaimed)
    }

    /// Regular files named by a digest that have no row and were last written before `cutoff`.
    fn orphan_files(&self, cutoff: i64) -> Result<Vec<String>, StoreError> {
        let mut found = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_digest(&name) || !entry.file_type()?.is_file() {
                continue;
            }
            if self.index.get_blob(&name)?.is_some() {
                continue;
            }
            if unix_seconds(entry.metadata()?.modified()?)? < cutoff {
                found.push(name);
            }
        }
        Ok(found)
    }

    /// Removes temporary files that a crash left behind. Returns how many were removed.
    pub fn sweep_temp(&self) -> Result<usize, StoreError> {
        let _guard = lock(&self.guard);
        fsx::sweep_temps(&self.root)
    }
}
