//! The sandbox of this machine, a Mac or a Linux computer.

use super::plan::{self, Plan};
use super::{
    Asked, Outcome, Prepared, PreparedContainer, SandboxSpec, Stop, Talk, Warden, folder, wall,
};
use crate::error::Result;
use std::path::{Path, PathBuf};
use std::sync::Arc;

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
    pub(super) closed: Vec<PathBuf>,
    pub(super) program: PathBuf,
    /// Ends a run whose kernel is gone. On Linux `bwrap` does that.
    pub(super) warden: Warden,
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
