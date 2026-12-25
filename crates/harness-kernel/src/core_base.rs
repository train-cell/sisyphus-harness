//! From what a change of the core starts (plan §10.8, H10 "Core change review", decision D57). A part of the store has a live version. The core has none:
//! it is the checkout itself, out of which this kernel runs. So the base of such a change is live when each of its files stands there with the
//! same bytes, and when nothing stands where a new file goes. Nobody can name another checkout.
//!
//! In the same way the kernel sees that a person has merged a change: then the files of the new version stand there. It never writes them.

use crate::app::App;
use crate::errors::KernelError;
use crate::named_files::digest;
use harness_ledger::evolution::candidates::CandidateRecord;
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, ArtifactManifest};
use harness_trust::paths::Ring0List;
use nix::errno::Errno;
use nix::fcntl::{OFlag, open, openat};
use nix::sys::stat::Mode;
use std::fs::File;
use std::io::{self, Read};
use std::os::fd::OwnedFd;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

/// More than the files that one small change touches. They are read once more while the ledger waits.
const MOST_BYTES: u64 = 8 << 20;
/// A plugin of the host has this file. Its other files have the paths of its own folder, and a person puts them into the source.
const PLUGIN: &str = "organ.json";

/// Whether a change starts from what is in use now: from the live version of its part, or, for the core, from the checkout of this kernel.
/// `base` is the digest that the change names, and `old` the version behind it.
pub fn is_in_use(
    app: &App,
    base: Option<&str>,
    old: Option<&ArtifactManifest>,
    new: &ArtifactManifest,
) -> Result<bool, KernelError> {
    let live = app.store.artifacts.current(&new.artifact_id.0)?;
    if !is_core(new) && !old.is_some_and(is_core) {
        return Ok(live.as_deref() == base);
    }
    if live.is_some() || base.is_some() != old.is_some() {
        return Ok(false);
    }
    has(app, &old.map_or_else(Vec::new, files_of), &files_of(new))
}

/// Which version of a change of the core stands in the checkout of this kernel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stands {
    /// Nobody has merged the change yet, or somebody has taken it back.
    Old,
    /// A person has merged it.
    New,
    /// The code has moved on, so what was measured says nothing about it.
    Neither,
}

/// Where a change of the core has come to. `None` for every other change, also for host code with the paths of a plugin.
pub fn stands(app: &App, change: &CandidateRecord) -> Result<Option<Stands>, KernelError> {
    let version = |sha256: &str| {
        app.store
            .artifacts
            .get_manifest(&change.artifact_id, sha256)
    };
    let new = version(&change.candidate_sha256)?;
    if !is_core(&new) {
        return Ok(None);
    }
    let old = change.baseline_sha256.as_deref().map(version).transpose()?;
    let old = old.as_ref().map_or_else(Vec::new, files_of);
    let new = files_of(&new);
    Ok(Some(if has(app, &old, &new)? {
        Stands::Old
    } else if has(app, &new, &old)? {
        Stands::New
    } else {
        Stands::Neither
    }))
}

/// Whether these files stand in the checkout, and none that only `other` has.
fn has(app: &App, files: &[Listed<'_>], other: &[Listed<'_>]) -> Result<bool, KernelError> {
    if files.iter().map(|file| file.bytes).sum::<u64>() > MOST_BYTES {
        let message = "the files that this change touches are too large for one change of the core";
        return Err(KernelError::new(-32004, "ERR_CHANGE_TOO_LARGE", message));
    }
    let Some(checkout) = app.guards.auto_promote.checkout() else {
        return Err(KernelError::new(
            -32005,
            "ERR_UNAVAILABLE",
            "this kernel was not started out of a checkout, so there is no code of the core to change",
        ));
    };
    is_live(checkout, files, other).map_err(|error| {
        let message = format!("the checkout cannot be read: {}", error.kind());
        KernelError::new(-32005, "ERR_UNAVAILABLE", message)
    })
}

/// Whether the files have the paths of the checkout.
#[must_use]
pub fn is_core(version: &ArtifactManifest) -> bool {
    let is_plugin = version.files.iter().any(|file| file.path.0 == PLUGIN);
    version.kind == ArtifactKind::CoreCode && !is_plugin
}

/// A file of the judge in the versions of a change of the core. None of them has any business to hold one, changed or not, also when the other
/// version says that it is of another kind.
#[must_use]
pub fn judge_in<'a>(versions: &[&'a ArtifactManifest]) -> Option<&'a str> {
    if !versions.iter().any(|version| is_core(version)) {
        return None;
    }
    let protected = Ring0List::built_in();
    let mut files = versions.iter().flat_map(|version| &version.files);
    files.find_map(|file| protected.contains(&file.path.0).then_some(&*file.path.0))
}

fn files_of(version: &ArtifactManifest) -> Vec<Listed<'_>> {
    let files = version.files.iter().map(|file| Listed {
        path: &file.path.0,
        sha256: &file.sha256.0,
        // The schema knows no negative size.
        bytes: file.bytes.unsigned_abs(),
        is_executable: file.executable,
    });
    files.collect()
}

/// One file of a version, with its path in the checkout.
#[derive(Debug, Clone, Copy)]
struct Listed<'a> {
    path: &'a str,
    sha256: &'a str,
    bytes: u64,
    is_executable: bool,
}

/// Whether the files of the old version are those of the checkout, and the ones that only the new version has are not there yet. An error is a disk
/// that does not answer. A link, a folder or a pipe in the place of a file is another base.
fn is_live(checkout: &Path, old: &[Listed<'_>], new: &[Listed<'_>]) -> io::Result<bool> {
    let top = open(
        checkout,
        OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC,
        Mode::empty(),
    )?;
    for file in old {
        match look(&top, file.path)? {
            Found::File(found) if is_same(&found, file)? => {}
            _ => return Ok(false),
        }
    }
    let is_new = |file: &&Listed<'_>| !old.iter().any(|known| known.path == file.path);
    for file in new.iter().filter(is_new) {
        if !matches!(look(&top, file.path)?, Found::Nothing) {
            return Ok(false);
        }
    }
    Ok(true)
}

enum Found {
    Nothing,
    File(File),
    /// Something else, or a way that does not lead down through folders alone.
    Other,
}

/// Goes down from the top, one name after the other, and through no link.
fn look(top: &OwnedFd, path: &str) -> io::Result<Found> {
    let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC;
    let names: Vec<&str> = path.split('/').collect();
    let is_plain = |name: &&str| !matches!(*name, "" | "." | "..");
    let Some((last, above)) = names.split_last().filter(|_| names.iter().all(is_plain)) else {
        return Ok(Found::Other);
    };
    let mut folder = top.try_clone()?;
    for name in above {
        folder = match openat(&folder, *name, flags | OFlag::O_DIRECTORY, Mode::empty()) {
            Ok(next) => next,
            Err(error) => return missing(error),
        };
    }
    let file = match openat(&folder, *last, flags, Mode::empty()) {
        Ok(file) => File::from(file),
        Err(error) => return missing(error),
    };
    Ok(if file.metadata()?.is_file() {
        Found::File(file)
    } else {
        Found::Other
    })
}

fn missing(error: Errno) -> io::Result<Found> {
    match error {
        Errno::ENOENT => Ok(Found::Nothing),
        // `O_NOFOLLOW` gives one of these for a link, `O_DIRECTORY` one for a file, and a socket the last ones.
        Errno::ELOOP | Errno::ENOTDIR | Errno::EMLINK | Errno::EOPNOTSUPP | Errno::ENXIO => {
            Ok(Found::Other)
        }
        other => Err(other.into()),
    }
}

fn is_same(file: &File, wanted: &Listed<'_>) -> io::Result<bool> {
    let about = file.metadata()?;
    let is_executable = about.permissions().mode() & 0o111 != 0;
    if about.len() != wanted.bytes || is_executable != wanted.is_executable {
        return Ok(false);
    }
    // One byte more than it should have: a file that grows meanwhile is another one.
    let found = digest(file.take(wanted.bytes + 1))
        .ok_or_else(|| io::Error::other("a file of the checkout"))?;
    Ok(found == wanted.sha256)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;
    use tempfile::TempDir;

    const LOOP: &str = "packages/runtime/src/loop.ts";
    const TEXT: &str = "export const ώρα = 1;\n";

    fn checkout() -> TempDir {
        let folder = tempfile::tempdir().unwrap();
        let place = folder.path().join(LOOP);
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, TEXT).unwrap();
        folder
    }

    fn hex(text: &str) -> String {
        digest(text.as_bytes()).unwrap()
    }

    fn listed<'a>(path: &'a str, sha256: &'a str, text: &str) -> Listed<'a> {
        Listed {
            path,
            sha256,
            bytes: text.len() as u64,
            is_executable: false,
        }
    }

    #[test]
    fn the_base_is_what_stands_in_the_checkout() {
        let folder = checkout();
        let digest = hex(TEXT);
        let base = listed(LOOP, &digest, TEXT);
        let is = |old: &[Listed<'_>], new: &[Listed<'_>]| is_live(folder.path(), old, new).unwrap();
        assert!(is(&[base], &[base]));
        // The same length, and another letter.
        let other = TEXT.replace('1', "2");
        let digest_of_other = hex(&other);
        assert!(!is(&[listed(LOOP, &digest_of_other, &other)], &[]));
        assert!(!is(&[listed(LOOP, &digest, "x")], &[]));
        let runs = Listed {
            is_executable: true,
            ..base
        };
        assert!(!is(&[runs], &[]), "it could be started before");
        assert!(!is(&[listed("packages/gone.ts", &digest, TEXT)], &[]));
    }

    #[test]
    fn a_new_file_goes_where_nothing_stands() {
        let folder = checkout();
        let digest = hex(TEXT);
        let is = |path: &str| {
            let new = [listed(path, &digest, TEXT)];
            is_live(folder.path(), &[], &new).unwrap()
        };
        assert!(is("packages/runtime/src/νέο.ts"));
        assert!(is("packages/other/src/new.ts"));
        assert!(!is(LOOP), "it is there, so this would be a change of it");
        assert!(!is("packages/runtime/src"), "a folder stands there");
        assert!(!is("packages/runtime/src/loop.ts/below"));
    }

    #[test]
    fn no_link_leads_to_a_base() {
        let folder = checkout();
        let digest = hex(TEXT);
        let top = folder.path();
        symlink(top.join(LOOP), top.join("link.ts")).unwrap();
        symlink(top.join("packages"), top.join("others")).unwrap();
        symlink(top.join("nowhere"), top.join("hanging")).unwrap();
        for path in ["link.ts", "others/runtime/src/loop.ts"] {
            assert!(
                !is_live(top, &[listed(path, &digest, TEXT)], &[]).unwrap(),
                "{path}"
            );
        }
        for path in [
            "hanging",
            "others/new.ts",
            "../new.ts",
            "./new.ts",
            "a//new.ts",
            "/tmp/new.ts",
        ] {
            assert!(
                !is_live(top, &[], &[listed(path, &digest, TEXT)]).unwrap(),
                "{path}"
            );
        }
    }

    #[test]
    fn a_checkout_that_is_gone_is_no_answer() {
        let folder = checkout();
        let place = folder.path().to_owned();
        drop(folder);
        assert!(is_live(&place, &[], &[]).is_err());
    }
}
