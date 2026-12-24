//! The revision that a project is at. An approval names it, and the kernel reads it again right before the action (plan Appendix B:
//! "exact target, base revision"). It reads the files of git and starts no program: a program would follow settings of the project.

use nix::fcntl::OFlag;
use std::fs::OpenOptions;
use std::io::{self, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};

/// A list of all refs of a very large project is some megabytes.
const MOST: u64 = 64 << 20;
/// A ref that names a ref that names a ref. Git itself stops at five.
const LINKS: usize = 5;

fn wrong(why: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why)
}

/// The text of a plain file, or nothing when there is none.
fn text(path: &Path) -> io::Result<Option<String>> {
    let opened = OpenOptions::new()
        .read(true)
        // A pipe with this name must not hold the kernel.
        .custom_flags(OFlag::O_NONBLOCK.bits())
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    if !file.metadata()?.is_file() {
        return Ok(None);
    }
    let mut text = String::new();
    file.take(MOST + 1).read_to_string(&mut text)?;
    if text.len() as u64 > MOST {
        return Err(wrong("a file of git is too long"));
    }
    Ok(Some(text))
}

fn is_revision(text: &str) -> bool {
    matches!(text.len(), 40 | 64)
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The folder that git keeps, and its data: `.git`, or the place that a `.git` file of a worktree names. The project can be a part of
/// what git keeps, so the folders above it count too.
fn git_folder(root: &Path) -> io::Result<Option<(&Path, PathBuf)>> {
    for folder in root.ancestors() {
        let own = folder.join(".git");
        if own.is_dir() {
            return Ok(Some((folder, own)));
        }
        if let Some(named) = text(&own)? {
            let place = named
                .strip_prefix("gitdir:")
                .ok_or_else(|| wrong("the file .git names no folder"))?;
            return Ok(Some((folder, folder.join(place.trim()))));
        }
    }
    Ok(None)
}

/// The data that all worktrees of a repository share. A worktree has its own HEAD and shares the refs.
fn shared_data(own: &Path) -> io::Result<PathBuf> {
    Ok(match text(&own.join("commondir"))? {
        Some(place) => own.join(place.trim()),
        None => own.to_path_buf(),
    })
}

/// Where a folder lies in what git keeps.
#[derive(Debug)]
pub struct Checkout<'a> {
    /// The folder with the `.git`.
    pub top: &'a Path,
    /// The real place of the data that all worktrees of the repository share.
    pub shared: PathBuf,
}

/// The checkout to which a folder belongs, by what its files say. `None` when it has no git.
pub fn checkout_of(root: &Path) -> io::Result<Option<Checkout<'_>>> {
    let Some((top, own)) = git_folder(root)? else {
        return Ok(None);
    };
    let shared = shared_data(&own)?.canonicalize()?;
    Ok(Some(Checkout { top, shared }))
}

/// The revision of the project now. `None` when it has no git or no commit yet.
pub fn revision(root: &Path) -> io::Result<Option<String>> {
    let Some((_, own)) = git_folder(root)? else {
        return Ok(None);
    };
    let shared = shared_data(&own)?;
    if shared.join("reftable").is_dir() {
        return Err(wrong("this build does not read a reftable"));
    }
    let mut next = text(&own.join("HEAD"))?.ok_or_else(|| wrong("there is no HEAD"))?;
    for _ in 0..LINKS {
        let found = next.trim();
        if is_revision(found) {
            return Ok(Some(found.to_owned()));
        }
        let name = found
            .strip_prefix("ref:")
            .map(str::trim)
            .ok_or_else(|| wrong("a ref of git cannot be read"))?;
        let is_plain = Path::new(name)
            .components()
            .all(|part| matches!(part, Component::Normal(_)));
        if !name.starts_with("refs/") || !is_plain {
            return Err(wrong("HEAD names no ref"));
        }
        // A ref of its own file is newer than the one in the list.
        let loose = match text(&own.join(name))? {
            Some(loose) => Some(loose),
            None => text(&shared.join(name))?,
        };
        next = match loose {
            Some(loose) => loose,
            None => return packed(&shared, name),
        };
    }
    Err(wrong("the refs of git go round in a circle"))
}

fn packed(shared: &Path, name: &str) -> io::Result<Option<String>> {
    let Some(list) = text(&shared.join("packed-refs"))? else {
        return Ok(None);
    };
    let found = list
        .lines()
        .filter_map(|line| line.split_once(' '))
        .find(|(revision, ref_name)| *ref_name == name && is_revision(revision));
    Ok(found.map(|(revision, _)| revision.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "1111111111111111111111111111111111111111";
    const TWO: &str = "2222222222222222222222222222222222222222";

    fn write(root: &Path, name: &str, text: &str) {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn a_project_without_git_or_without_a_commit_has_no_revision() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(revision(root.path()).unwrap(), None);
        write(root.path(), ".git/HEAD", "ref: refs/heads/main\n");
        assert_eq!(revision(root.path()).unwrap(), None);
    }

    #[test]
    fn a_branch_is_read_from_its_file_first_and_then_from_the_list() {
        let root = tempfile::tempdir().unwrap();
        write(root.path(), ".git/HEAD", "ref: refs/heads/κλάδος/a\n");
        let list = format!("# pack-refs with: peeled\n{ONE} refs/heads/κλάδος/a\n^{TWO}\n");
        write(root.path(), ".git/packed-refs", &list);
        assert_eq!(revision(root.path()).unwrap().as_deref(), Some(ONE));
        write(root.path(), ".git/refs/heads/κλάδος/a", &format!("{TWO}\n"));
        assert_eq!(revision(root.path()).unwrap().as_deref(), Some(TWO));
        write(root.path(), "a/part/file", "");
        let part = revision(&root.path().join("a/part")).unwrap();
        assert_eq!(part.as_deref(), Some(TWO));
        write(root.path(), ".git/HEAD", ONE);
        assert_eq!(revision(root.path()).unwrap().as_deref(), Some(ONE));
    }

    #[test]
    fn a_worktree_has_its_own_head_and_the_refs_of_its_project() {
        let place = tempfile::tempdir().unwrap();
        write(place.path(), "main/.git/HEAD", "ref: refs/heads/main\n");
        write(place.path(), "main/.git/refs/heads/main", ONE);
        write(place.path(), "main/.git/refs/heads/side", TWO);
        write(
            place.path(),
            "main/.git/worktrees/side/HEAD",
            "ref: refs/heads/side\n",
        );
        write(
            place.path(),
            "main/.git/worktrees/side/commondir",
            "../..\n",
        );
        let folder = place.path().join("main/.git/worktrees/side");
        write(
            place.path(),
            "side/.git",
            &format!("gitdir: {}\n", folder.display()),
        );
        let side = revision(&place.path().join("side")).unwrap();
        assert_eq!(side.as_deref(), Some(TWO));
    }

    #[test]
    fn what_cannot_be_read_is_an_error_and_never_no_revision() {
        let root = tempfile::tempdir().unwrap();
        for head in [
            "",
            "something",
            "ref: refs/heads/../../../elsewhere",
            "ref: /etc/passwd",
            "ref: HEAD",
        ] {
            write(root.path(), ".git/HEAD", head);
            assert!(revision(root.path()).is_err(), "{head}");
        }
        write(root.path(), ".git/HEAD", "ref: refs/heads/a\n");
        write(root.path(), ".git/refs/heads/a", "ref: refs/heads/a\n");
        assert!(revision(root.path()).is_err());
        std::fs::create_dir(root.path().join(".git/reftable")).unwrap();
        assert!(revision(root.path()).is_err());
    }
}
