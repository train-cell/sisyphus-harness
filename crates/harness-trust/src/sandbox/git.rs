//! Finds the git data that a worktree shares with the main checkout, and what of it git reads in the sandbox.

use super::plan::{real_folder, refuse};
use crate::error::Result;
use nix::fcntl::OFlag;
use std::fs::OpenOptions;
use std::io::{self, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

/// All that git reads of the shared data for an answer, each by its name in that folder. People and tools keep more there: a `.env`, keys,
/// hooks with a token, the data of submodules, and in a bare repository the other worktrees with all their files.
const PARTS: [&str; 11] = [
    "HEAD",
    "config",
    "config.worktree",
    "packed-refs",
    "refs",
    "reftable",
    "objects",
    "info",
    "logs",
    "shallow",
    "worktrees",
];
/// The longest such file. It holds one path.
const MOST: u64 = 64 * 1024;

/// Somebody else may have made the file: a pipe with its name must not hold the kernel, and an endless one must not fill it.
pub(crate) fn read(file: &Path, most: u64) -> io::Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(OFlag::O_NONBLOCK.bits())
        .open(file)?;
    let mut bytes = Vec::new();
    if !file.metadata()?.is_file() || file.take(most + 1).read_to_end(&mut bytes)? as u64 > most {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

fn line_of(file: &Path) -> Result<String> {
    let text = read(file, MOST)
        .and_then(|bytes| String::from_utf8(bytes).map_err(|_| io::ErrorKind::InvalidData.into()));
    let text = text.map_err(|error| {
        refuse(format!(
            "the git data of the worktree cannot be read: {}",
            error.kind()
        ))
    })?;
    Ok(text.trim_end_matches(['\n', '\r']).to_owned())
}

/// The places that a run may read of this shared folder. One that is not there yet is among them: git makes `packed-refs` when it packs, and a
/// job may run at that time. A link is not, because it would open the place that it leads to.
pub(super) fn parts(shared: &Path) -> Vec<PathBuf> {
    let all = PARTS.iter().map(|name| shared.join(name));
    all.filter(|place| !place.is_symlink()).collect()
}

/// The folder for `SandboxSpec::git`: the data that this worktree shares with the main checkout. A main checkout and a folder without git
/// have none, because their data lies inside. The `.git` file is a file of the project, so it is believed only when the
/// folder that it names points back to it.
pub fn git_folders(worktree: &Path) -> Result<Vec<PathBuf>> {
    let mark = real_folder(worktree)?.join(".git");
    if !mark.is_file() || mark.is_symlink() {
        return Ok(Vec::new());
    }
    let stranger = || refuse("the .git file of the worktree does not belong to a git folder");
    let text = line_of(&mark)?;
    let named = Path::new(text.strip_prefix("gitdir: ").ok_or_else(stranger)?);
    let data = real_folder(&worktree.join(named)).map_err(|_| stranger())?;
    let back = line_of(&data.join("gitdir")).map_err(|_| stranger())?;
    if data.join(back).canonicalize().ok() != mark.canonicalize().ok() {
        return Err(stranger());
    }
    let shared =
        real_folder(&data.join(line_of(&data.join("commondir"))?)).map_err(|_| stranger())?;
    // `<shared>/worktrees/<name>` is the only place that git uses, and it never lies in the worktree itself: there the run could have
    // written it, to open a folder above its project.
    let is_in_place = data.parent() == Some(&shared.join("worktrees"));
    let is_own_work = mark.parent().is_some_and(|tree| data.starts_with(tree));
    if !is_in_place || is_own_work || !shared.join("objects").is_dir() {
        return Err(stranger());
    }
    Ok(vec![shared])
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::super::SandboxSpec;
    use super::super::plan::Plan;
    use super::*;
    use std::fs;

    /// A folder with the names that git uses for shared data, and in it the data of the worktree `name`, which point to `tree`.
    fn shared(base: &Path, name: &str, tree: &Path) -> PathBuf {
        let data = base.join("worktrees").join(name);
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(base.join("objects")).unwrap();
        fs::write(data.join("gitdir"), format!("{}/.git\n", tree.display())).unwrap();
        fs::write(data.join("commondir"), "../..\n").unwrap();
        data
    }

    #[test]
    fn a_worktree_of_git_has_one_shared_folder() {
        let folder = tempfile::tempdir().unwrap();
        let base = folder.path().canonicalize().unwrap();
        let (main, tree) = (base.join("main/.git"), base.join("tree"));
        fs::create_dir(&tree).unwrap();
        let data = shared(&main, "tree", &tree);
        fs::write(tree.join(".git"), format!("gitdir: {}\n", data.display())).unwrap();
        assert_eq!(git_folders(&tree).unwrap(), [main]);
    }

    /// The project lies in a folder that happens to be named `worktrees`, with a folder `objects` beside it, and what git would have
    /// written was written in the project.
    #[test]
    fn data_that_lie_in_the_worktree_or_too_deep_open_no_folder_above_it() {
        let folder = tempfile::tempdir().unwrap();
        let base = folder.path().canonicalize().unwrap();
        fs::create_dir(base.join("objects")).unwrap();
        for (place, back, up) in [(".", ".git", "../.."), ("data", "../.git", "../../..")] {
            let tree = base.join("worktrees").join(format!("project-{}", up.len()));
            fs::create_dir_all(&tree).unwrap();
            fs::create_dir_all(tree.join("data")).unwrap();
            fs::write(tree.join(".git"), format!("gitdir: {place}\n")).unwrap();
            fs::write(tree.join(place).join("gitdir"), back).unwrap();
            fs::write(tree.join(place).join("commondir"), up).unwrap();
            assert!(git_folders(&tree).is_err(), "{place}");
        }
        // The data of another worktree of this name lie one folder too deep.
        let tree = base.join("tree");
        fs::create_dir(&tree).unwrap();
        let data = base.join("worktrees/a/b");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("gitdir"), format!("{}/.git", tree.display())).unwrap();
        fs::write(data.join("commondir"), "../../..").unwrap();
        fs::write(tree.join(".git"), format!("gitdir: {}", data.display())).unwrap();
        assert!(git_folders(&tree).is_err());
    }

    /// A repository whose data is a home, or lies where keys are, opens nothing there. It refuses no command either.
    #[test]
    fn a_home_and_a_place_with_keys_open_no_part_and_refuse_no_command() {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path().canonicalize().unwrap();
        let project = home.join("code/tree");
        let (keys, usual) = (home.join("Library/main.git"), home.join("code/main.git"));
        for place in [&project, &keys, &usual] {
            fs::create_dir_all(place).unwrap();
        }
        let plan = |shared: &Path| {
            let mut spec = SandboxSpec::new(vec!["/bin/ls".into()], &project);
            spec.git = vec![shared.to_path_buf()];
            Plan::new(&spec, std::slice::from_ref(&home)).unwrap().git
        };
        assert_eq!(plan(&usual), parts(&usual));
        assert!(plan(&home).is_empty() && plan(&keys).is_empty());
        assert!(plan(home.parent().unwrap()).is_empty());
    }

    #[test]
    fn a_link_is_no_part_and_a_name_that_is_not_there_yet_is_one() {
        let folder = tempfile::tempdir().unwrap();
        let base = folder.path().canonicalize().unwrap();
        std::os::unix::fs::symlink("/", base.join("logs")).unwrap();
        std::os::unix::fs::symlink("nowhere", base.join("info")).unwrap();
        let found = parts(&base);
        assert!(found.contains(&base.join("packed-refs")));
        assert!(!found.contains(&base.join("logs")) && !found.contains(&base.join("info")));
    }
}
