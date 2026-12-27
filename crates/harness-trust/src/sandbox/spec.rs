//! The request for a command behind a wall, and the answer. Both are the same on every system; what a system makes of the request stands
//! in `plan` and in `windows::wall`.

use crate::error::{Code, Result, TrustError};
use crate::text::Pattern;
use std::collections::BTreeMap;
use std::num::NonZeroU16;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// Places in a home that hold keys and settings, on every system. Nothing opens them, not even as a tool folder.
pub(crate) const KEYS: [&str; 15] = [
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
const LONGEST: Duration = Duration::from_secs(24 * 3600);

/// Whether a caller may set this variable.
pub(crate) fn is_known_variable(name: &str) -> bool {
    let is_language = name.starts_with("LC_") && !name.contains(['=', '\0']);
    VARIABLES.contains(&name) || is_language
}

pub(crate) fn refuse(message: impl Into<String>) -> TrustError {
    TrustError::new(Code::SandboxSpec, message)
}

/// How much a command may use. Every limit is always set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// The time until the command is asked to end.
    pub wall: Duration,
    /// The time between asking and killing.
    pub grace: Duration,
    /// Both streams together.
    pub output_bytes: usize,
    /// For each process.
    pub cpu_seconds: u64,
    /// For each file.
    pub file_bytes: u64,
    pub open_files: u32,
    /// More processes than the user has when it starts.
    pub processes: u32,
}

impl Limits {
    /// The same limits, when each one is set and in range.
    pub(crate) fn checked(&self) -> Result<Self> {
        let is_set = !self.wall.is_zero()
            && self.wall <= LONGEST
            && self.grace <= LONGEST
            && self.output_bytes > 0
            && self.cpu_seconds > 0
            && self.file_bytes >= 1024
            && self.open_files >= 16
            && self.processes > 0;
        if is_set {
            Ok(self.clone())
        } else {
            Err(refuse("a limit of the sandbox is missing or out of range"))
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            wall: Duration::from_secs(120),
            grace: Duration::from_secs(5),
            output_bytes: 8 << 20,
            cpu_seconds: 3600,
            file_bytes: 4 << 30,
            open_files: 4096,
            processes: 1024,
        }
    }
}

/// What to run, and all that it may reach. Everything that is not named here is closed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxSpec {
    pub argv: Vec<String>,
    /// Where it starts. It lies in the project.
    pub folder: PathBuf,
    /// Folders that it may read.
    pub project: Vec<PathBuf>,
    /// Tool chains: readable, and no pattern of `unreadable` applies there.
    pub tools: Vec<PathBuf>,
    /// Shared git data of a worktree (`git_folders`). Only what git needs for an answer is readable there. A folder that lies in a place
    /// which nothing opens stays closed, and the command runs without it.
    pub git: Vec<PathBuf>,
    /// Places that it may change: a worktree, an overlay, the editable scope of a contract. A folder stays where it is.
    pub writable: Vec<PathBuf>,
    /// Where build tools keep their results and caches from one run to the next: a folder outside the project, made for this
    /// project alone. Without it they write into the private folder of the run, and nothing is left of it.
    pub results: Option<PathBuf>,
    /// Parts of `writable` that stay as they are: tests, the baseline. Git data and Ring 0 are added by themselves.
    pub protected: Vec<PathBuf>,
    /// Parts that it can neither read nor change: private and sealed inputs.
    pub hidden: Vec<PathBuf>,
    /// Patterns of files that nobody reads, with their exceptions (`Engine::unreadable`).
    pub unreadable: Vec<Pattern>,
    /// Patterns of files that stay as they are, with their exceptions (`Engine::unwritable`). What nobody reads is one of them, unless
    /// the same pattern stands here with other exceptions.
    pub unwritable: Vec<Pattern>,
    /// Files and folders of `writable` that stay as they are, each by the name that the disk has. A link is held itself, and not what it
    /// leads to.
    pub unsaved: Vec<PathBuf>,
    /// Names of files and folders that nobody makes, changes or moves, at any depth. Behind each are the folders in it that stay open.
    pub frozen: Vec<(&'static str, &'static [&'static str])>,
    /// Only names from the list above are accepted.
    pub environment: BTreeMap<String, String>,
    /// The port of the recording proxy, or of the relay to a place, on the loopback address. Without it there is no network at all.
    pub proxy_port: Option<NonZeroU16>,
    pub input: Vec<u8>,
    /// It speaks for a command on another computer (`prepare_remote`).
    #[cfg(unix)]
    pub courier: Option<super::Courier>,
    pub limits: Limits,
}

impl SandboxSpec {
    /// A command that may read `folder` and change nothing.
    #[must_use]
    pub fn new(argv: Vec<String>, folder: &Path) -> Self {
        Self {
            argv,
            folder: folder.to_path_buf(),
            project: vec![folder.to_path_buf()],
            tools: Vec::new(),
            git: Vec::new(),
            writable: Vec::new(),
            results: None,
            protected: Vec::new(),
            hidden: Vec::new(),
            unreadable: Vec::new(),
            unwritable: Vec::new(),
            unsaved: Vec::new(),
            frozen: Vec::new(),
            environment: BTreeMap::new(),
            proxy_port: None,
            input: Vec::new(),
            #[cfg(unix)]
            courier: None,
            limits: Limits::default(),
        }
    }
}

/// Why a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// The code of the command itself. 126 and 127 say that it could not start.
    Exited(i32),
    /// The number of a signal, for example when a quota was used up.
    Signal(i32),
    Deadline,
    OutputLimit,
    /// Someone called `Stop::now`.
    Stopped,
}

/// What came out of a run. No process of it is left.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub end: End,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Processes that were still there when the command had ended by itself. They were stopped.
    pub left_behind: usize,
    /// False when it is sure that nothing of the command has run, and then `stderr` says why. What the command itself writes never counts here.
    pub has_begun: bool,
    pub duration: Duration,
}

/// Ends a run from another thread (`trust.kill_sandbox`).
#[derive(Debug, Clone, Default)]
pub struct Stop(Arc<AtomicBool>);

impl Stop {
    pub fn now(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    #[must_use]
    pub fn is_set(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}
