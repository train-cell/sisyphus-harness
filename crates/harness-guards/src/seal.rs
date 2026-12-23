//! Whether Ring 0 of a checkout is as its owner sealed it (plan §6.3). `scripts/seal_ring0.sh` writes the seal, this module only
//! reads it. A checkout counts as sealed when every file in the list has its digest and no other file belongs to Ring 0.

use crate::error::{Code, GuardError, Result};
use harness_store::names::nfc;
use harness_trust::paths::Ring0List;
use nix::fcntl::{OFlag, open};
use nix::sys::stat::Mode;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

const SEAL: &str = "policy/RING0.sha256";
const LIST: &str = "policy/ring0.toml";
const LONGEST_SEAL: u64 = 4 * 1024 * 1024;
/// Folders that `.gitignore` leaves out, so the seal does not know them. They hold thousands of files of other projects.
const IGNORED_FOLDERS: [&str; 14] = [
    ".git",
    ".cache",
    ".worktrees",
    "target",
    "node_modules",
    "dist",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "playwright-report",
    "test-results",
    ".idea",
];

/// A seal that holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sealed {
    /// How many files it protects.
    pub files: usize,
}

fn unsealed(why: impl Into<String>) -> GuardError {
    GuardError::new(Code::Ring0Unsealed, why)
}

/// The checkout that a program or a folder belongs to.
#[must_use]
pub fn checkout_of(place: &Path) -> Option<PathBuf> {
    place
        .ancestors()
        .find(|folder| folder.join(LIST).is_file())
        .map(Path::to_path_buf)
}

/// Checks a checkout against its seal. Any doubt is an answer too: `ERR_RING0_UNSEALED`.
pub fn check(checkout: &Path) -> Result<Sealed> {
    let root = checkout
        .canonicalize()
        .map_err(|_| unsealed("the checkout cannot be found"))?;
    let sealed = read_seal(&root)?;
    for (name, digest) in &sealed {
        // A link in the middle of the path would lead to a place that is not protected.
        let mut place = root.clone();
        for part in name.split('/') {
            place.push(part);
            match fs::symlink_metadata(&place) {
                Ok(found) if !found.is_symlink() => {}
                Ok(_) => return Err(unsealed(format!("a link: {name}"))),
                Err(_) => return Err(unsealed(format!("missing: {name}"))),
            }
        }
        match digest_of(&place) {
            Some(now) if now == *digest => {}
            Some(_) => return Err(unsealed(format!("changed: {name}"))),
            None => return Err(unsealed(format!("cannot be read: {name}"))),
        }
    }
    for name in protected_files(&root)? {
        if !sealed.contains_key(&name) {
            return Err(unsealed(format!("new: {name}")));
        }
    }
    Ok(Sealed {
        files: sealed.len(),
    })
}

/// The files of Ring 0 that a checkout holds now, the same ones as `scripts/harness_dev/ring0.py --list`. A link among them
/// is refused: whoever owns the other place can change it later.
pub fn protected_files(root: &Path) -> Result<Vec<String>> {
    let on_disk = fs::read_to_string(root.join(LIST))
        .ok()
        .and_then(|text| Ring0List::parse(&text).ok())
        .ok_or_else(|| unsealed("the list of Ring 0 cannot be read"))?;
    let lists = [Ring0List::built_in(), &on_disk];
    let mut found = Vec::new();
    walk(root, root, &mut |name, is_link| {
        // The seal cannot hold its own digest. It was opened as a file and is no link.
        if name == SEAL || !lists.iter().any(|list| list.contains(&name)) {
            return Ok(());
        }
        if is_link {
            return Err(unsealed(format!("a link: {name}")));
        }
        found.push(name);
        Ok(())
    })?;
    found.sort();
    Ok(found)
}

fn read_file(path: &Path, longest: u64) -> Option<Vec<u8>> {
    let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC;
    let file = File::from(open(path, flags, Mode::empty()).ok()?);
    let found = file.metadata().ok()?;
    if !found.is_file() || found.len() > longest {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(longest + 1).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn digest_of(path: &Path) -> Option<String> {
    let bytes = read_file(path, u64::MAX - 1)?;
    let digest = Sha256::digest(&bytes);
    Some(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The lines `<64 small hex digits>  <name>`. A list that does not protect its own rules is no seal of Ring 0.
fn read_seal(root: &Path) -> Result<BTreeMap<String, String>> {
    if fs::symlink_metadata(root.join(SEAL)).is_err() {
        return Err(unsealed("Ring 0 is not sealed"));
    }
    let damaged = || unsealed("the seal of Ring 0 is damaged");
    let bytes = read_file(&root.join(SEAL), LONGEST_SEAL).ok_or_else(damaged)?;
    let text = String::from_utf8(bytes).map_err(|_| damaged())?;
    let mut sealed = BTreeMap::new();
    for line in text.lines() {
        let (digest, name) = line.split_once("  ").ok_or_else(damaged)?;
        let is_digest = digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        let is_name = !name.is_empty()
            && name
                .split('/')
                .all(|part| !part.is_empty() && part != "." && part != "..");
        if !is_digest || !is_name {
            return Err(damaged());
        }
        // One name can say one thing only.
        if sealed.insert(nfc(name), digest.to_owned()).is_some() {
            return Err(damaged());
        }
    }
    if sealed.contains_key(LIST) {
        Ok(sealed)
    } else {
        Err(damaged())
    }
}

fn is_ignored(name: &str, is_folder: bool) -> bool {
    if is_folder {
        return IGNORED_FOLDERS.contains(&name) || name == ".vscode";
    }
    name == ".DS_Store"
        || name == ".env"
        || (name.starts_with(".env.") && name != ".env.example")
        || [".local.md", ".pyc", ".tsbuildinfo"]
            .iter()
            .any(|end| name.ends_with(end))
}

/// Shows every file and link of the checkout to `look`, by its name below the top.
fn walk(
    root: &Path,
    folder: &Path,
    look: &mut impl FnMut(String, bool) -> Result<()>,
) -> Result<()> {
    let unreadable = |_| unsealed("a folder of the checkout cannot be read");
    for entry in fs::read_dir(folder).map_err(unreadable)? {
        let entry = entry.map_err(unreadable)?;
        let kind = entry.file_type().map_err(unreadable)?;
        let path = entry.path();
        let below = path.strip_prefix(root).ok().and_then(Path::to_str);
        // A name that is no text could be anything.
        let Some(below) = below else {
            return Err(unsealed("the checkout holds a name that is no text"));
        };
        if is_ignored(&entry.file_name().to_string_lossy(), kind.is_dir()) {
            continue;
        }
        if kind.is_dir() {
            walk(root, &path, look)?;
        } else {
            look(nfc(below), kind.is_symlink())?;
        }
    }
    Ok(())
}
