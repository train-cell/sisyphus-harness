//! The words of `docker run` for a command in a container, drawn from the same checked plan as the sandbox (D71). A container that sees more
//! than a command here would be a way around the sandbox, so `layers` says for both what is closed.
//!
//! The project lies at `/work`. Nothing else of this computer is in the container: no folder with tools, no shared git data and no result
//! of an earlier command.

use super::layers::{Way, held, opened};
use super::plan::{Plan, refuse};
use super::spec::Limits;
use crate::error::{Result, TrustError};
use crate::place::{Refusal, check_argv, check_folder};
use harness_protocol::contracts_generated::place_generated::PlaceContainer;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, Metadata};
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

/// The label with the ID of the home whose kernel has made a container. Only such a container is ever removed.
pub const LABEL: &str = "harness.home";
/// The beginning of each name.
pub const PREFIX: &str = "harness-";
/// Where the project lies in the container.
const WORK: &str = "/work";
/// Each closed place is a mount of its own. More of them make the command longer than a system takes.
const MOST_MOUNTS: usize = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum How {
    Read,
    Write,
    /// Nobody reads the file: an empty one lies over it.
    EmptyFile,
    /// The same for a folder.
    EmptyFolder,
    /// An empty folder too, and each place in it that is open is a mount of its own (`by_own_names`).
    Listed,
}

/// A place in the project that the container gets in another way than the folder above it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mount {
    /// Below the project. No name is the project itself.
    pub at: PathBuf,
    pub how: How,
}

/// One command in a container of its own.
#[derive(Debug, Clone, Copy)]
pub struct Container<'a> {
    pub place: &'a PlaceContainer,
    pub argv: &'a [String],
    /// Where it starts, below the project.
    pub folder: &'a str,
    pub name: &'a str,
    /// The ID of the home (`LABEL`).
    pub home: &'a str,
    /// The number of a user and of a group.
    pub user: &'a str,
    pub project: &'a Path,
    /// The project itself comes first (`mounts`).
    pub mounts: &'a [Mount],
    /// The same as for a command on this computer. The entry of the place has its own ones for the memory and the number of processes.
    pub limits: &'a Limits,
}

/// Everything after `docker`, or the reason why there is no such container.
pub fn words(container: &Container<'_>) -> std::result::Result<Vec<String>, Refusal> {
    let Container { place, limits, .. } = container;
    check_argv(container.argv)?;
    check_folder(container.folder)?;
    check_names(container)?;
    let project = mountable(container.project)?;
    if project == "/" {
        let why = "the whole disk is no project";
        return Err(Refusal::new("ERR_MOUNT_ROOT", why));
    }
    let memory = place.memory_mb;
    let mut found: Vec<String> = [
        "run",
        // It goes when its program ends, and the kernel removes it besides.
        "--rm",
        "--init",
        // An image that is not there is a message and never a download.
        "--pull=never",
        // The output goes to the kernel, which takes the secrets out of it. Docker would keep a second copy on the disk.
        "--log-driver=none",
        "--name",
        container.name,
        "--label",
        &format!("{LABEL}={}", container.home),
        "--network=none",
        "--user",
        container.user,
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        &format!("--memory={memory}m"),
        &format!("--memory-swap={memory}m"),
        &format!("--cpus={}", place.cpus),
        &format!("--pids-limit={}", place.pids),
        // No image of its memory on the disk, no endless file, not every open file.
        "--ulimit=core=0",
        &format!("--ulimit=nofile={0}:{0}", limits.open_files),
        &format!("--ulimit=fsize={0}:{0}", limits.file_bytes),
        // An image can name a program that Docker starts again and again. Nobody has said yes to it.
        "--no-healthcheck",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,size=64m",
        "--stop-timeout=5",
    ]
    .map(str::to_owned)
    .to_vec();
    let (of_project, closed) = container.mounts.split_first().ok_or_else(unmountable)?;
    if of_project.at != Path::new("") {
        return Err(unmountable());
    }
    let whole = bind(&project, WORK, of_project.how);
    found.extend(["--mount".to_owned(), whole]);
    for mount in closed {
        let at = below(&mount.at)?;
        let (source, target) = (format!("{project}/{at}"), format!("{WORK}/{at}"));
        found.extend(["--mount".to_owned(), bind(&source, &target, mount.how)]);
    }
    let start = match container.folder {
        "." => WORK.to_owned(),
        folder => format!("{WORK}/{folder}"),
    };
    // The program is named as the one that starts. Else an image could put another program before the words that a person has read.
    let (program, rest) = container.argv.split_at(1);
    found.extend(["--workdir".to_owned(), start, "--entrypoint".to_owned()]);
    found.extend(program.iter().cloned());
    found.push(place.image.clone());
    found.extend(rest.iter().cloned());
    Ok(found)
}

fn bind(source: &str, target: &str, how: How) -> String {
    match how {
        How::Read => format!("type=bind,source={source},target={target},readonly"),
        How::Write => format!("type=bind,source={source},target={target}"),
        How::EmptyFile => format!("type=bind,source=/dev/null,target={target},readonly"),
        How::EmptyFolder => {
            format!("type=tmpfs,target={target},tmpfs-size=4096,tmpfs-mode=0500,readonly")
        }
        How::Listed => {
            format!("type=tmpfs,target={target},tmpfs-size=65536,tmpfs-mode=0555,readonly")
        }
    }
}

fn check_names(container: &Container<'_>) -> std::result::Result<(), Refusal> {
    let is_hex = |text: &str, length| {
        text.len() == length && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    };
    let random = container.name.strip_prefix(PREFIX);
    if !random.is_some_and(|random| is_hex(random, 32)) || !is_hex(container.home, 16) {
        let why = "the kernel names its containers so that nobody else has the name";
        return Err(Refusal::new("ERR_NAME", why));
    }
    let numbers: Vec<Option<u32>> = container
        .user
        .split(':')
        .map(|part| part.parse().ok().filter(|_| !part.starts_with('+')))
        .collect();
    match numbers.as_slice() {
        _ if container.user == "root" => {}
        [Some(user), Some(group)] if *user != 0 && *group != 0 => return Ok(()),
        [Some(_), Some(_)] => {}
        _ => {
            let why = "a user of a container is two numbers";
            return Err(Refusal::new("ERR_USER", why));
        }
    }
    let why = "nothing runs as root in a container";
    Err(Refusal::new("ERR_USER_ROOT", why))
}

/// A path as the option `--mount` carries it. Its parts stand between commas, so a comma would begin another part.
fn mountable(path: &Path) -> std::result::Result<String, Refusal> {
    let is_plain = |c: char| !matches!(c, ',' | '=' | '"') && !c.is_control();
    let text = path.to_str().filter(|text| text.chars().all(is_plain));
    let text = text.filter(|text| text.starts_with('/'));
    text.map(str::to_owned).ok_or_else(unmountable)
}

fn below(path: &Path) -> std::result::Result<String, Refusal> {
    let is_plain = path
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let text = mountable(&Path::new("/").join(path)).ok();
    let text = text.filter(|_| is_plain && path != Path::new(""));
    text.map(|text| text[1..].to_owned())
        .ok_or_else(unmountable)
}

fn unmountable() -> Refusal {
    let why = "a place of the project has a name that a container cannot take";
    Refusal::new("ERR_MOUNT_PATH", why)
}

/// What the container has of the project, from the plan of the command.
pub fn mounts(plan: &Plan, project: &Path) -> Result<Vec<Mount>> {
    let found = laid(plan, project)?;
    if cfg!(target_os = "macos") {
        return by_own_names(&found, project);
    }
    // Here the container has the kernel of this computer, and that one finds the mount by whatever name the disk answers to.
    Ok(found)
}

/// What lies over the project. A container sorts its mounts by their depth and not by their order, so a mount above others takes them away,
/// and none is left below a folder that is closed.
fn laid(plan: &Plan, project: &Path) -> Result<Vec<Mount>> {
    let mut found: Vec<Mount> = Vec::new();
    for layer in opened(plan).into_iter().chain(held(plan)?) {
        // By its real name: the container has the project under another one, and a link leads there from inside.
        let real = match (layer.place.canonicalize(), layer.way) {
            (Ok(real), _) => real,
            (Err(_), Way::ReadIfThere | Way::Hide) => continue,
            (Err(_), Way::Read | Way::Write) => {
                return Err(refuse("a place of the project is gone"));
            }
        };
        let how = match layer.way {
            Way::Read | Way::ReadIfThere => How::Read,
            Way::Write => How::Write,
            Way::Hide if real.is_dir() => How::EmptyFolder,
            Way::Hide => How::EmptyFile,
        };
        // What lies outside of the project is not in the container at all.
        if let Ok(at) = real.strip_prefix(project) {
            lay(&mut found, at, how);
        }
    }
    let Some((first, rest)) = found.split_first() else {
        return Err(refuse("the project is not open to this command"));
    };
    if first.at != Path::new("") || !matches!(first.how, How::Read | How::Write) {
        return Err(refuse("the project is not open to this command"));
    }
    if rest.len() > MOST_MOUNTS {
        return Err(too_many());
    }
    Ok(found)
}

fn too_many() -> TrustError {
    refuse("the project has too many closed places for a container, or too much beside them")
}

/// The disk of a Mac answers to a name in other letters too: `.ENV` is `.env`, and an accent can be written in two ways. A container there
/// runs in a computer of its own that knows nothing of it, so a mount lies over one name only, and the folder above it would give the same
/// file away by another. So a folder with a closed place somewhere below it is not shared itself: an empty one stands for it, and in it each
/// place that is open, by its own name.
///
/// Nothing new can be made in such a folder. A link in it is missing, because Docker would open what it leads to.
fn by_own_names(laid: &[Mount], project: &Path) -> Result<Vec<Mount>> {
    let mut names = OwnNames {
        project,
        own: BTreeMap::new(),
        above: BTreeSet::new(),
        found: Vec::new(),
    };
    for mount in laid {
        names.own.insert(number(&names.look(&mount.at)?), mount.how);
        for folder in mount.at.ancestors().skip(1) {
            names.above.insert(number(&names.look(folder)?));
        }
    }
    let top = names.look(Path::new(""))?;
    names.share(PathBuf::new(), &top, How::EmptyFolder)?;
    Ok(names.found)
}

/// A file or a folder, whatever its name is.
type Number = (u64, u64);

pub(super) fn number(meta: &Metadata) -> Number {
    (meta.dev(), meta.ino())
}

struct OwnNames<'a> {
    project: &'a Path,
    /// The places that have a way of their own.
    own: BTreeMap<Number, How>,
    /// The folders above them.
    above: BTreeSet<Number>,
    found: Vec<Mount>,
}

impl OwnNames<'_> {
    fn look(&self, at: &Path) -> Result<Metadata> {
        let found = fs::symlink_metadata(self.project.join(at));
        found.map_err(|_| refuse("a place of the project is gone"))
    }

    /// `how` is the way of the folder above.
    fn share(&mut self, at: PathBuf, meta: &Metadata, how: How) -> Result<()> {
        let number = number(meta);
        let how = self.own.get(&number).copied().unwrap_or(how);
        if self.found.len() > MOST_MOUNTS {
            return Err(too_many());
        }
        if !self.above.contains(&number) {
            self.found.push(Mount { at, how });
            return Ok(());
        }
        let entries = fs::read_dir(self.project.join(&at))
            .map_err(|_| refuse("a folder of the project cannot be read"))?;
        let mut inside: Vec<_> = entries.flatten().map(|entry| entry.file_name()).collect();
        inside.sort();
        let folder = at.clone();
        self.found.push(Mount {
            at,
            how: How::Listed,
        });
        for name in inside {
            let at = folder.join(name);
            // One that went away meanwhile is not shared either.
            let meta = self.look(&at).ok();
            if let Some(meta) = meta.filter(|meta| meta.is_dir() || meta.is_file()) {
                self.share(at, &meta, how)?;
            }
        }
        Ok(())
    }
}

fn lay(found: &mut Vec<Mount>, at: &Path, how: How) {
    found.retain(|mount| !mount.at.starts_with(at));
    let above = found
        .iter()
        .filter(|mount| at.starts_with(&mount.at))
        .max_by_key(|mount| mount.at.components().count());
    let is_so_already =
        above.is_some_and(|mount| mount.how == how || mount.how == How::EmptyFolder);
    if !is_so_already {
        let at = at.to_path_buf();
        found.push(Mount { at, how });
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests;
