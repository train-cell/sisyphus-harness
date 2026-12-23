//! Checks the settings of a run and turns them into real paths. What asks for too much is refused here, before anything runs.

use super::{Limits, SandboxSpec};
use crate::error::{Code, Result, TrustError};
use crate::paths::ring0_patterns;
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
const PRIVATE: [&str; 11] = [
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
    pub(super) writable: Vec<PathBuf>,
    pub(super) protected: Vec<PathBuf>,
    pub(super) hidden: Vec<PathBuf>,
    pub(super) unreadable: Vec<(String, Vec<String>)>,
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

/// The real path of something that may not be there yet: its folder is real, and its name is plain.
fn real_or_new(path: &Path) -> Result<PathBuf> {
    if let Ok(found) = path.canonicalize() {
        return real(&found);
    }
    let (Some(folder), Some(Component::Normal(name))) =
        (path.parent(), path.components().next_back())
    else {
        return Err(refuse("a path of the sandbox has no name"));
    };
    readable(real(folder)?.join(name))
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
        let mut plan = Self {
            argv: spec.argv.clone(),
            folder: real_folder(&spec.folder)?,
            project: all(&spec.project, real_folder)?,
            tools: all(&spec.tools, real)?,
            writable: all(&spec.writable, real_folder)?,
            protected: all(&spec.protected, real_or_new)?,
            hidden: all(&spec.hidden, real_or_new)?,
            unreadable: spec.unreadable.clone(),
            ring0: Vec::new(),
            environment: environment(spec)?,
            proxy_port: spec.proxy_port.map(std::num::NonZero::get),
            input: spec.input.clone(),
            limits: limits(&spec.limits)?,
            closed: closed.to_vec(),
            keys,
        };
        for path in plan.project.iter().chain(&plan.tools).chain(&plan.writable) {
            // The place itself or a folder above it would open all of it.
            if closed.iter().any(|place| place.starts_with(path))
                || path == Path::new("/private/var")
            {
                return Err(refuse(
                    "a home or another private place cannot be opened as a whole",
                ));
            }
            if plan.keys.iter().any(|place| path.starts_with(place)) {
                return Err(refuse("a place with keys cannot be opened"));
            }
        }
        for path in &plan.writable.clone() {
            if SYSTEM.iter().any(|place| overlaps(path, Path::new(place))) {
                return Err(refuse("a folder of the system cannot be writable"));
            }
            let Some(patterns) = ring0_patterns(path) else {
                return Err(refuse("a part of Ring 0 cannot be writable"));
            };
            plan.ring0.extend(patterns);
        }
        if !plan
            .project
            .iter()
            .chain(&plan.writable)
            .any(|root| plan.folder.starts_with(root))
        {
            return Err(refuse("the command must start in the project"));
        }
        Ok(plan)
    }

    /// Every folder that the command can read by name.
    pub(super) fn opened(&self) -> impl Iterator<Item = &PathBuf> {
        self.project.iter().chain(&self.tools).chain(&self.writable)
    }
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
