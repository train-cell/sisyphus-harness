//! Checks the settings of a run and turns them into real paths. What asks for too much is refused here, before anything runs.

use super::git;
use super::kept::Kept;
use super::names::{Reach, second_names};
use super::pattern::Folded;
use super::{Limits, SandboxSpec};
use crate::error::{Code, Result, TrustError};
use crate::paths::{Ring0Patterns, ring0_patterns};
use crate::rules::Pattern;
use crate::text::fold;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

/// Folders of the system. No run can write there.
pub(super) const SYSTEM: [&str; 12] = [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/System",
    "/Library",
    "/private/etc",
    "/etc",
    "/opt",
    "/Applications",
    "/dev",
];
/// Closed for reading and writing (Appendix B). A project below one of them is opened by name.
const PRIVATE: [&str; 12] = [
    "/Users",
    "/home",
    "/root",
    "/Volumes",
    "/Users/Shared",
    "/Library/Keychains",
    "/private/tmp",
    "/private/var/tmp",
    "/private/var/folders",
    "/opt/homebrew/var",
    "/usr/local/var",
    "/opt/local/var",
];
/// Places in a home that hold keys and settings. Nothing opens them, not even as a tool folder.
const KEYS: [&str; 16] = [
    ".ssh",
    ".aws",
    ".gnupg",
    ".docker",
    ".kube",
    ".azure",
    ".config/gh",
    ".config/gcloud",
    ".config/op",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".cargo/credentials.toml",
    ".cargo/credentials",
    "Library",
];
/// The variables that a caller may set. None of them loads code into a program of the system or names a secret.
const VARIABLES: [&str; 34] = [
    "PATH",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "COLORTERM",
    "NO_COLOR",
    "FORCE_COLOR",
    "CLICOLOR",
    "COLUMNS",
    "LINES",
    "CI",
    "SOURCE_DATE_EPOCH",
    "RUST_BACKTRACE",
    "RUST_LOG",
    "RUSTUP_HOME",
    "RUSTUP_TOOLCHAIN",
    "CARGO_HOME",
    "CARGO_TARGET_DIR",
    "CARGO_INCREMENTAL",
    "CARGO_NET_OFFLINE",
    "CARGO_TERM_COLOR",
    "PYTHONDONTWRITEBYTECODE",
    "PYTHONUNBUFFERED",
    "PYTHONPATH",
    "PYTHONHASHSEED",
    "UV_OFFLINE",
    "VIRTUAL_ENV",
    "NODE_ENV",
    "NPM_CONFIG_OFFLINE",
    "GOPATH",
    "GOCACHE",
    "GOFLAGS",
    "DEVELOPER_DIR",
];
const DEFAULT_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const LONGEST: Duration = Duration::from_secs(24 * 3600);

/// A checked run. Every path is absolute, real and free of characters that a profile could misread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub(super) argv: Vec<String>,
    pub(super) folder: PathBuf,
    pub(super) project: Vec<PathBuf>,
    pub(super) tools: Vec<PathBuf>,
    /// Parts of shared git data. Some may not be there yet.
    pub(super) git: Vec<PathBuf>,
    pub(super) writable: Vec<PathBuf>,
    pub(super) results: Option<PathBuf>,
    pub(super) protected: Vec<PathBuf>,
    pub(super) hidden: Vec<PathBuf>,
    pub(super) unreadable: Vec<Pattern>,
    /// Patterns of files that stay as they are, with those that nobody reads.
    pub(super) unwritable: Vec<Pattern>,
    /// The files of these patterns that are there now.
    pub(super) kept: Kept,
    /// Folders above them, which stay where they are.
    pub(super) pins: Vec<PathBuf>,
    /// The names of `SandboxSpec::frozen` as patterns, with their open folders as exceptions.
    pub(super) frozen: Vec<Pattern>,
    /// Patterns of Ring 0, when a writable folder is a checkout of this product.
    pub(super) ring0: Vec<String>,
    pub(super) environment: BTreeMap<String, String>,
    pub(super) proxy_port: Option<u16>,
    pub(super) input: Vec<u8>,
    pub(super) limits: Limits,
    /// Homes and other private places.
    pub(super) closed: Vec<PathBuf>,
    /// Places with keys, closed after everything else.
    pub(super) keys: Vec<PathBuf>,
}

pub(super) fn refuse(message: impl Into<String>) -> TrustError {
    TrustError::new(Code::SandboxSpec, message)
}

/// The private places of this machine: those of the system, and the home of this user wherever it is.
pub(super) fn closed_places() -> Vec<PathBuf> {
    let user = nix::unistd::User::from_uid(nix::unistd::getuid())
        .ok()
        .flatten();
    let named = std::env::var_os("HOME").map(PathBuf::from);
    let homes = [user.map(|user| user.dir), named];
    let mut places: Vec<PathBuf> = PRIVATE.iter().map(PathBuf::from).collect();
    for home in homes
        .into_iter()
        .flatten()
        .filter(|home| home.is_absolute())
    {
        let real = home.canonicalize().unwrap_or(home);
        if !places.contains(&real) && real != Path::new("/") {
            places.push(real);
        }
    }
    places
}

/// The real path of something that is there.
fn real(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err(refuse("a path of the sandbox must be absolute"));
    }
    let real = path.canonicalize().map_err(|error| {
        refuse(format!(
            "a path of the sandbox cannot be used: {}",
            error.kind()
        ))
    })?;
    readable(real)
}

pub(super) fn real_folder(path: &Path) -> Result<PathBuf> {
    let real = real(path)?;
    if real.is_dir() {
        Ok(real)
    } else {
        Err(refuse("a folder of the sandbox is no folder"))
    }
}

/// A profile and an argument list hold paths as text. Characters that end a text there are refused, not escaped.
fn readable(path: PathBuf) -> Result<PathBuf> {
    let is_plain = path.to_str().is_some_and(|text| {
        !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '\\'))
    });
    if is_plain {
        Ok(path)
    } else {
        Err(refuse(
            "a path of the sandbox has a character that is not allowed",
        ))
    }
}

/// The real path of something that may not be there yet: the part that exists is real, and the names after it are plain.
fn real_or_new(path: &Path) -> Result<PathBuf> {
    let mut missing = Vec::new();
    let mut at = path;
    // A link that leads nowhere exists as a name, so it is no new name.
    while at.symlink_metadata().is_err() {
        let (Some(folder), Some(Component::Normal(name))) =
            (at.parent(), at.components().next_back())
        else {
            return Err(refuse("a path of the sandbox has no name"));
        };
        missing.push(name);
        at = folder;
    }
    let mut found = real(at)?;
    found.extend(missing.into_iter().rev());
    readable(found)
}

/// What nobody may read, nobody may change or move either: under another name it could be read.
fn unwritable(spec: &SandboxSpec) -> Vec<Pattern> {
    let is_named = |pattern: &String| spec.unwritable.iter().any(|(other, _)| other == pattern);
    let unreadable = spec
        .unreadable
        .iter()
        .filter(|(pattern, _)| !is_named(pattern));
    spec.unwritable.iter().chain(unreadable).cloned().collect()
}

fn frozen((name, open): &(&str, &[&str])) -> Pattern {
    let folders = open.iter().map(|open| format!("**/{name}/{open}"));
    let unless = folders.flat_map(|folder| [format!("{folder}/**"), folder]);
    (format!("**/{name}"), unless.collect())
}

fn overlaps(one: &Path, other: &Path) -> bool {
    one.starts_with(other) || other.starts_with(one)
}

impl Plan {
    /// Checks a request. `closed` are the private places of the machine.
    pub fn new(spec: &SandboxSpec, closed: &[PathBuf]) -> Result<Self> {
        let all =
            |paths: &[PathBuf], check: fn(&Path) -> Result<PathBuf>| -> Result<Vec<PathBuf>> {
                paths.iter().map(|path| check(path)).collect()
            };
        if spec.argv.first().is_none_or(String::is_empty)
            || spec.argv.iter().any(|word| word.contains('\0'))
        {
            return Err(refuse("the command is empty or has a zero byte"));
        }
        let keys: Vec<PathBuf> = closed
            .iter()
            .flat_map(|home| KEYS.iter().map(move |name| home.join(name)))
            .collect();
        // The place itself or a folder above it would open all of it.
        let is_private = |path: &Path| {
            closed.iter().any(|place| place.starts_with(path)) || path == Path::new("/private/var")
        };
        let has_keys = |path: &Path| keys.iter().any(|place| path.starts_with(place));
        let mut git = all(&spec.git, real_folder)?;
        git.retain(|shared| !is_private(shared) && !has_keys(shared));
        let mut plan = Self {
            argv: spec.argv.clone(),
            folder: real_folder(&spec.folder)?,
            project: all(&spec.project, real_folder)?,
            tools: all(&spec.tools, real)?,
            git: git.iter().flat_map(|shared| git::parts(shared)).collect(),
            writable: all(&spec.writable, real_or_new)?,
            results: spec.results.as_deref().map(real_folder).transpose()?,
            protected: all(&spec.protected, real_or_new)?,
            hidden: all(&spec.hidden, real_or_new)?,
            unreadable: spec.unreadable.clone(),
            unwritable: unwritable(spec),
            kept: Kept::default(),
            pins: Vec::new(),
            frozen: spec.frozen.iter().map(frozen).collect(),
            ring0: Vec::new(),
            environment: environment(spec)?,
            proxy_port: spec.proxy_port.map(std::num::NonZero::get),
            input: spec.input.clone(),
            limits: limits(&spec.limits)?,
            closed: closed.to_vec(),
            keys: keys.clone(),
        };
        for path in &spec.unsaved {
            if plan.writable.iter().any(|root| overlaps(path, root)) {
                plan.protected.push(readable(path.clone())?);
            }
        }
        if let Some(results) = &plan.results {
            if plan
                .project
                .iter()
                .chain(&plan.writable)
                .any(|place| overlaps(place, results))
            {
                return Err(refuse(
                    "the folder for results must lie outside the project",
                ));
            }
            plan.writable.push(results.clone());
        }
        for path in plan.project.iter().chain(&plan.tools).chain(&plan.writable) {
            if is_private(path) {
                return Err(refuse(
                    "a home or another private place cannot be opened as a whole",
                ));
            }
            if has_keys(path) {
                return Err(refuse("a place with keys cannot be opened"));
            }
        }
        let mut with_a_folder = Vec::new();
        for path in &plan.writable.clone() {
            if SYSTEM.iter().any(|place| overlaps(path, Path::new(place))) {
                return Err(refuse("a folder of the system cannot be writable"));
            }
            let Some(patterns) = ring0_patterns(path) else {
                return Err(refuse("a part of Ring 0 cannot be writable"));
            };
            with_a_folder.extend(brought(&patterns));
            plan.ring0.extend(patterns.list);
            plan.ring0.extend(patterns.below);
        }
        if !plan
            .project
            .iter()
            .chain(&plan.writable)
            .any(|root| plan.folder.starts_with(root))
        {
            return Err(refuse("the command must start in the project"));
        }
        let roots = plan.tops();
        let areas = plan.writable.iter().filter(|area| roots.contains(area));
        let kept = Kept::of(
            roots.clone(),
            areas.cloned().collect(),
            plan.results.clone(),
            &plan.unwritable,
            &with_a_folder,
        )?;
        plan.pins = kept.pins()?;
        plan.protected.extend(kept.git());
        plan.protected.extend(kept.behind_links());
        plan.kept = kept;
        let of_ring0 = |pattern: &String| (anywhere(pattern), Vec::new());
        let ring0: Vec<Pattern> = plan.ring0.iter().map(of_ring0).collect();
        let read_only = plan.unwritable.iter().chain(&plan.frozen).chain(&ring0);
        let (closed, kept) = (Folded::of(&plan.unreadable), Folded::of(read_only));
        let names = second_names(&roots, |path| plan.reach(path, &roots, &closed, &kept))?;
        plan.hidden.extend(names.hidden);
        plan.protected.extend(names.protected);
        Ok(plan)
    }

    /// The folders of the project, readable or writable. Nobody but build tools writes into the one for results, no link leads from there
    /// into the project, and what they unpack there runs nowhere by itself.
    pub(super) fn tops(&self) -> Vec<PathBuf> {
        let all = self.project.iter().chain(&self.writable);
        all.filter(|root| Some(*root) != self.results.as_ref())
            .cloned()
            .collect()
    }

    /// What the run may do with a file under this name, before its other names are looked at.
    fn reach(&self, path: &Path, roots: &[PathBuf], closed: &Folded, kept: &Folded) -> Reach {
        let is_below = |places: &[PathBuf]| places.iter().any(|place| path.starts_with(place));
        let fits = |patterns: &Folded| {
            roots
                .iter()
                .filter_map(|root| path.strip_prefix(root).ok())
                // A name that cannot be read as text cannot be compared.
                .any(|relative| relative.to_str().is_none_or(|name| patterns.fits(name)))
        };
        if is_below(&self.hidden) || is_below(&self.keys) || fits(closed) {
            return Reach::Closed;
        }
        let is_git = path.components().any(|part| {
            part.as_os_str()
                .to_str()
                .is_some_and(|name| fold(name) == ".git")
        });
        if is_git || !is_below(&self.writable) || is_below(&self.protected) || fits(kept) {
            return Reach::Read;
        }
        Reach::Write
    }

    /// The folders that stay open in a folder of `frozen`.
    pub(super) fn open_in(&self, folder: &Path) -> Vec<PathBuf> {
        let name = folder.file_name().unwrap_or_default().to_string_lossy();
        let own = |(pattern, _): &&Pattern| *pattern == anywhere(&fold(&name));
        let unless = self.frozen.iter().filter(own).flat_map(|(_, open)| open);
        unless
            .filter(|open| !open.ends_with('*'))
            .filter_map(|open| Some(folder.join(open.rsplit('/').next()?)))
            .collect()
    }

    /// Every folder that the command can read by name.
    pub(super) fn opened(&self) -> impl Iterator<Item = &PathBuf> {
        let given = self.project.iter().chain(&self.tools).chain(&self.git);
        given.chain(&self.writable)
    }
}

/// The patterns of Ring 0 for a file that comes with a folder: in another one it is free, and with this one it gets its place. They are those
/// that name one file in a folder that need not be there, like `bin/harness-kernel`, and all that lies below a place in a checkout. What the
/// list names at every depth is not looked for. On a Mac the profile refuses such a name in the whole project, so there only a folder that was
/// made in the temporary one of the run brings it. On Linux nothing refuses a new one.
fn brought(ring0: &Ring0Patterns) -> Vec<Pattern> {
    let has_a_folder = |pattern: &&String| pattern.contains('/') && !pattern.starts_with("**/");
    let files = ring0.list.iter().filter(has_a_folder).chain(&ring0.below);
    files
        .filter(|pattern| !pattern.ends_with("/**"))
        .map(|pattern| (anywhere(pattern), Vec::new()))
        .collect()
}

/// A pattern of Ring 0 in a form that finds it at any depth: the top of a checkout can lie deeper than the project.
pub(super) fn anywhere(pattern: &str) -> String {
    format!("**/{}", pattern.trim_start_matches("**/"))
}

fn limits(limits: &Limits) -> Result<Limits> {
    let is_set = !limits.wall.is_zero()
        && limits.wall <= LONGEST
        && limits.grace <= LONGEST
        && limits.output_bytes > 0
        && limits.cpu_seconds > 0
        && limits.file_bytes >= 1024
        && limits.open_files >= 16
        && limits.processes > 0;
    if is_set {
        Ok(limits.clone())
    } else {
        Err(refuse("a limit of the sandbox is missing or out of range"))
    }
}

/// The variables of the command. The home and the temporary folder are added later, because they are made for each run.
fn environment(spec: &SandboxSpec) -> Result<BTreeMap<String, String>> {
    let mut found = BTreeMap::from([
        ("PATH".to_owned(), DEFAULT_PATH.to_owned()),
        // Reading commands of git would try to write their index, which is read-only here.
        ("GIT_OPTIONAL_LOCKS".to_owned(), "0".to_owned()),
    ]);
    // A folder of the project that looks like git data can name a program that git starts. These win over such a file.
    let settings = [
        ("safe.bareRepository", "explicit"),
        ("core.fsmonitor", "false"),
    ];
    found.insert("GIT_CONFIG_COUNT".to_owned(), settings.len().to_string());
    for (at, (key, value)) in settings.into_iter().enumerate() {
        found.insert(format!("GIT_CONFIG_KEY_{at}"), key.to_owned());
        found.insert(format!("GIT_CONFIG_VALUE_{at}"), value.to_owned());
    }
    for (name, value) in &spec.environment {
        if !(VARIABLES.contains(&name.as_str()) || name.starts_with("LC_"))
            || value.contains('\0')
            || name.contains(['=', '\0'])
        {
            return Err(refuse(format!(
                "the variable {name:?} is not on the list of the sandbox"
            )));
        }
        found.insert(name.clone(), value.clone());
    }
    if let Some(port) = spec.proxy_port {
        for name in [
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
        ] {
            found.insert(name.to_owned(), format!("http://127.0.0.1:{port}"));
        }
    }
    Ok(found)
}
