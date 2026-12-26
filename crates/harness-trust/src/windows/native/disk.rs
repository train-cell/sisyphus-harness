//! The questions of `wall` about the disk.

use super::{fault, wide};
use crate::error::{Code, Result, TrustError, io_error};
use crate::sandbox::pattern::closed_in;
use crate::text::Pattern;
use crate::windows::names::Place;
use crate::windows::wall::Disk;
use std::fs;
use std::io::ErrorKind;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::{
    ERROR_HANDLE_EOF, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FindClose, FindFirstFileNameW, FindNextFileNameW,
};

pub(super) struct ThisDisk;

fn unread(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SandboxSpec,
        "a path of the sandbox cannot be used",
        error,
    )
}

/// What Windows says about a path, taken apart once more. A place that has only a device name or lies on another computer is refused.
fn place_of(path: &Path) -> Result<Place> {
    path.to_str()
        .ok_or_else(|| {
            TrustError::new(
                Code::SandboxSpec,
                "a path of the sandbox cannot be read as text",
            )
        })
        .and_then(Place::new)
}

impl Disk for ThisDisk {
    fn real(&self, place: &Place) -> Result<Option<Place>> {
        match Path::new(&place.verbatim()).canonicalize() {
            Ok(real) => place_of(&real).map(Some),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(unread(&error)),
        }
    }

    fn fitting(&self, folder: &Place, patterns: &[Pattern]) -> Result<Vec<Place>> {
        if patterns.is_empty() {
            return Ok(Vec::new());
        }
        let found = closed_in(Path::new(&folder.verbatim()), patterns).ok_or_else(|| {
            TrustError::new(
                Code::SandboxUnavailable,
                "the project cannot be searched for files that stay closed",
            )
        })?;
        found.iter().map(|path| place_of(path)).collect()
    }

    fn inside(&self, folder: &Place) -> Result<Vec<Place>> {
        let mut found = Vec::new();
        for entry in fs::read_dir(folder.verbatim()).map_err(|error| unread(&error))? {
            let entry = entry.map_err(|error| unread(&error))?;
            // It is looked at by itself and not where it leads.
            let meta = entry.metadata().map_err(|error| unread(&error))?;
            let is_link = meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
            if !is_link && let Ok(place) = place_of(&entry.path()) {
                found.push(place);
            }
        }
        found.sort_by_key(Place::text);
        Ok(found)
    }

    fn second_names(&self, place: &Place) -> Result<Vec<Place>> {
        let mut found = Vec::new();
        let mut waiting = vec![PathBuf::from(place.verbatim())];
        while let Some(path) = waiting.pop() {
            let meta = match path.symlink_metadata() {
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                meta => meta.map_err(|error| unread(&error))?,
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                // What a link leads to is another file, with names of its own.
                continue;
            }
            if meta.is_dir() {
                for entry in fs::read_dir(&path).map_err(|error| unread(&error))? {
                    waiting.push(entry.map_err(|error| unread(&error))?.path());
                }
            } else {
                found.extend(names_of(&place_of(&path)?)?);
            }
        }
        Ok(found)
    }
}

/// More than the longest path of Windows.
const LONGEST: usize = 32_768;

/// The question about the names of one file, until it is closed.
struct Search(HANDLE);

impl Drop for Search {
    fn drop(&mut self) {
        // SAFETY: the call that began the search has made this handle, and it is closed once.
        unsafe { FindClose(self.0) };
    }
}

/// All names of a file but the one that is given. Windows says them without the drive. So the given one has to be among them: when it is
/// not, the others lie somewhere else than they seem to, and nobody knows where.
fn names_of(file: &Place) -> Result<Vec<Place>> {
    let what = "the names of a closed file cannot be read";
    let unknown = || TrustError::new(Code::SandboxUnavailable, what);
    let path = wide(&file.verbatim());
    let room = u32::try_from(LONGEST).unwrap_or(u32::MAX);
    let mut name = vec![0_u16; LONGEST];
    let mut length = room;
    // SAFETY: the path ends with a zero and lives longer than the call, and `name` has as many places as `length` says.
    let search =
        unsafe { FindFirstFileNameW(path.as_ptr(), 0, &raw mut length, name.as_mut_ptr()) };
    if search == INVALID_HANDLE_VALUE {
        return Err(fault(what));
    }
    let search = Search(search);
    let drive = file.text().chars().next().unwrap_or_default();
    let mut names = Vec::new();
    loop {
        let end = name.iter().position(|letter| *letter == 0);
        let text = String::from_utf16(&name[..end.ok_or_else(unknown)?]).map_err(|_| unknown())?;
        names.push(Place::new(&format!("{drive}:{text}"))?);
        length = room;
        // SAFETY: the search is open, and `name` has as many places as `length` says.
        if unsafe { FindNextFileNameW(search.0, &raw mut length, name.as_mut_ptr()) } != 0 {
            continue;
        }
        // SAFETY: the call has no conditions.
        if unsafe { GetLastError() } == ERROR_HANDLE_EOF {
            break;
        }
        return Err(fault(what));
    }
    let all = names.len();
    names.retain(|name| name != file);
    if names.len() == all {
        return Err(unknown());
    }
    Ok(names)
}
