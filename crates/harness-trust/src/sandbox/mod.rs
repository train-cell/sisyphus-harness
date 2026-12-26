//! Runs a command where it can reach only what it was given (Appendix B, "Sandbox").
//!
//! macOS uses `sandbox-exec` with a profile that denies everything and then opens the project, Linux uses `bwrap` with a
//! seccomp program. When the sandbox is missing or does not hold, nothing runs: the answer is `ERR_SANDBOX_UNAVAILABLE`, and
//! no setting asks for wider access.

pub mod bridge;
pub mod bwrap;
mod client;
pub mod container;
mod courier;
mod folder;
mod git;
pub mod holder;
mod kept;
mod layers;
mod members;
mod names;
mod overlay;
mod pattern;
mod plan;
pub mod relay;
mod run;
pub mod seatbelt;
pub mod seccomp;
mod ssh;
mod streams;
mod talk;
mod wall;
pub mod warden;

pub use courier::Courier;
pub use folder::remove_tree;
pub use git::git_folders;
pub(crate) use git::read as read_file;
pub use holder::{Asked, PreparedContainer};
pub use overlay::Overlay;
pub use plan::Plan;
pub use run::{End, Live, Outcome, Prepared, Stop};
pub use ssh::{AskedRemote, PreparedRemote};
pub use streams::only_streams;
pub use talk::Talk;
pub use wall::RESULTS;
pub use warden::Warden;

use crate::error::Result;
use crate::rules::Pattern;
use std::collections::BTreeMap;
use std::num::NonZeroU16;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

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
    /// Only names from the list in `plan.rs` are accepted.
    pub environment: BTreeMap<String, String>,
    /// The port of the recording proxy, or of the relay to a place, on the loopback address. Without it there is no network at all.
    pub proxy_port: Option<NonZeroU16>,
    pub input: Vec<u8>,
    /// It speaks for a command on another computer (`prepare_remote`).
    pub courier: Option<Courier>,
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
            courier: None,
            limits: Limits::default(),
        }
    }
}

/// A home or another private place, or a folder above one. The sandbox opens none of these as a whole, not even for a project.
#[must_use]
pub fn is_private_as_a_whole(place: &Path) -> bool {
    plan::closed_places()
        .iter()
        .any(|closed| closed.starts_with(place))
}

/// The sandbox of this machine.
#[derive(Debug, Clone)]
pub struct Sandbox {
    /// Places that are closed even when a tool folder or a project is above them.
    closed: Vec<PathBuf>,
    program: PathBuf,
    /// Ends a run whose kernel is gone. On Linux `bwrap` does that.
    warden: Warden,
}

impl Sandbox {
    /// Finds the sandbox of the system. Without one the answer is `ERR_SANDBOX_UNAVAILABLE`.
    pub fn of_this_machine(warden: Warden) -> Result<Self> {
        Ok(Self {
            closed: plan::closed_places(),
            program: wall::find_program()?,
            warden,
        })
    }

    /// Closes one more place, like a second home. Nothing can open a place again.
    pub fn also_closed(mut self, place: &Path) -> Result<Self> {
        self.closed.push(plan::real_folder(place)?);
        Ok(self)
    }

    /// Runs a command to its end, or until its deadline, a limit or `stop`. It returns only when no process of the
    /// sandbox is left.
    pub fn run(&self, spec: &SandboxSpec, stop: &Stop) -> Result<Outcome> {
        self.prepare(spec, stop)?.run(stop)
    }

    /// The same for a program that somebody talks with until it ends. What it says goes to `talk`, and the outcome has only its first
    /// complaints. It may change nothing: no answer of it is worth a change that nobody has asked about.
    pub fn talk(&self, spec: &SandboxSpec, stop: &Stop, talk: &Talk) -> Result<Outcome> {
        let is_reader = spec.writable.is_empty() && spec.input.is_empty();
        let outcome = if is_reader {
            self.prepare(spec, stop)
                .and_then(|prepared| prepared.talk(stop, talk))
        } else {
            Err(plan::refuse(
                "a program that somebody talks with changes nothing and gets no other input",
            ))
        };
        talk.end();
        outcome
    }

    /// Everything that can refuse a command, up to the moment before it begins. A stop ends each wait in it.
    pub fn prepare(&self, spec: &SandboxSpec, stop: &Stop) -> Result<Prepared> {
        let plan = Plan::new(spec, &self.closed)?;
        let folder = Arc::new(folder::PrivateFolder::new()?);
        if let Some(courier) = plan.courier.as_ref().filter(|_| !stop.is_set()) {
            courier.lay(&folder)?;
        }
        let wall = wall::Wall::new(&self.program, &plan, &folder)?;
        let warden = cfg!(target_os = "macos").then_some(&self.warden);
        Prepared::new(plan, wall, folder, stop, warden)
    }

    /// The same for a command in a container (`holder`): it sees what `spec` opens of the project, and nothing else of this computer.
    pub fn prepare_container(
        &self,
        spec: &SandboxSpec,
        asked: &Asked<'_>,
        stop: &Stop,
    ) -> Result<PreparedContainer> {
        let plan = Plan::new(spec, &self.closed)?;
        PreparedContainer::new(plan, asked, self.warden.program(), stop)
    }
}

/// Runs a command in the sandbox of this machine (`trust.run_sandboxed`).
pub fn run_sandboxed(spec: &SandboxSpec, stop: &Stop, warden: Warden) -> Result<Outcome> {
    Sandbox::of_this_machine(warden)?.run(spec, stop)
}
