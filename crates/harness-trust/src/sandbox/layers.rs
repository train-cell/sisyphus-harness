//! What a command finds in its project, layer over layer: a later one lies over an earlier one. A sandbox of Linux and a container are both
//! made of layers and both draw this list, so nothing can be closed in the one and open in the other. The profile of macOS has patterns
//! instead, and says the same with them.

use super::pattern::closed_in;
use super::plan::{Plan, refuse};
use crate::error::Result;
use crate::rules::Pattern;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Way {
    Read,
    /// The same for a place that may be gone.
    ReadIfThere,
    Write,
    /// Nobody reads it. A folder is empty instead, and so is a file.
    Hide,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Layer {
    pub way: Way,
    pub place: PathBuf,
}

fn layer(way: Way) -> impl Fn(PathBuf) -> Layer {
    move |place| Layer { way, place }
}

fn folders(places: &[PathBuf]) -> Vec<PathBuf> {
    let folders = places.iter().filter(|path| path.is_dir());
    folders.cloned().collect()
}

fn search(root: &Path, patterns: &[Pattern]) -> Result<Vec<PathBuf>> {
    closed_in(root, patterns).ok_or_else(|| refuse("the project is too large to be searched"))
}

/// What the command may read, then what it may change.
pub(super) fn opened(plan: &Plan) -> Vec<Layer> {
    let read = plan.tools.iter().chain(&plan.project).cloned();
    // What git makes later, like `packed-refs`, a command that runs already does not see here.
    let git = plan.git.iter().cloned();
    // Nothing can be bound over a name that is not there yet, so a new file of the scope stays closed for commands here.
    let writable = plan.writable.iter().filter(|path| path.exists()).cloned();
    read.map(layer(Way::Read))
        .chain(git.map(layer(Way::ReadIfThere)))
        .chain(writable.map(layer(Way::Write)))
        .collect()
}

/// What stays as it is although a folder above it may be changed, and last what is hidden.
pub(super) fn held(plan: &Plan) -> Result<Vec<Layer>> {
    let mut found = Vec::new();
    let mut hold = |way: Way, place: PathBuf| found.push(Layer { way, place });
    let writable = folders(&plan.writable);
    for root in &writable {
        hold(Way::ReadIfThere, root.join(".git"));
    }
    for path in &plan.protected {
        hold(Way::ReadIfThere, path.clone());
    }
    if !plan.frozen.is_empty() {
        for root in &writable {
            for path in search(root, &plan.frozen)? {
                // A bind holds what a link leads to, and the link itself could be led to something else.
                if path.is_symlink() {
                    return Err(refuse(
                        "a folder of packages is a link, and nothing holds it here",
                    ));
                }
                hold(Way::ReadIfThere, path.clone());
                // Through a link such a bind would open a folder outside of the project.
                let is_folder = |open: &PathBuf| open.is_dir() && !open.is_symlink();
                for open in plan.open_in(&path).into_iter().filter(is_folder) {
                    hold(Way::Write, open);
                }
            }
        }
    }
    if !plan.ring0.is_empty() {
        let patterns = plan.ring0.iter();
        let patterns: Vec<Pattern> = patterns
            .map(|pattern| (ring0_form(pattern), Vec::new()))
            .collect();
        for root in &writable {
            for path in search(root, &patterns)? {
                hold(Way::Read, path);
            }
        }
    }
    // What is there. A new one comes only with a folder that is moved or under a new name, and `Kept::put_aside` finds it afterwards.
    for path in plan.kept.places() {
        hold(Way::ReadIfThere, path.to_path_buf());
    }
    let mut hidden = plan.hidden.clone();
    hidden.extend(plan.keys.iter().cloned());
    if !plan.unreadable.is_empty() {
        for root in folders(&plan.project).iter().chain(&writable) {
            hidden.extend(search(root, &plan.unreadable)?);
        }
    }
    hidden.sort();
    hidden.dedup();
    for path in hidden {
        if plan.opened().any(|root| path.starts_with(root)) && path.exists() {
            hold(Way::Hide, path);
        }
    }
    Ok(found)
}

/// A pattern of the Ring 0 list for a walk: the folder itself is found, so its content needs no line of its own.
fn ring0_form(pattern: &str) -> String {
    format!(
        "**/{}",
        pattern.trim_start_matches("**/").trim_end_matches("/**")
    )
}
