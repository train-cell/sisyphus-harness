//! Finds the git data that a worktree shares with the main checkout, so that git can read it in the sandbox.

use super::plan::{real_folder, refuse};
use crate::error::Result;
use std::path::{Path, PathBuf};

fn line_of(file: &Path) -> Result<String> {
    let text = std::fs::read_to_string(file).map_err(|error| {
        refuse(format!(
            "the git data of the worktree cannot be read: {}",
            error.kind()
        ))
    })?;
    Ok(text.trim_end_matches(['\n', '\r']).to_owned())
}

/// The folders for `SandboxSpec::tools`: the data of the worktree and the shared data. A main checkout and a folder without git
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
    // `<shared>/worktrees/<name>` is the only place that git uses.
    if !data.starts_with(shared.join("worktrees")) || !shared.join("objects").is_dir() {
        return Err(stranger());
    }
    Ok(vec![shared])
}
