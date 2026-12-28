//! Runs a command where it can reach only what it was given (Appendix B, "Sandbox").
//!
//! macOS uses `sandbox-exec` with a profile that denies everything and then opens the project, Linux uses `bwrap` with a
//! seccomp program. When the sandbox is missing or does not hold, nothing runs: the answer is `ERR_SANDBOX_UNAVAILABLE`, and
//! no setting asks for wider access.
//!
//! On Windows only the request and the patterns of file names are here. What Windows makes of them stands in `windows`.

#[cfg_attr(
    not(unix),
    allow(
        dead_code,
        reason = "Windows needs only the search, and no pattern for a profile"
    )
)]
pub(crate) mod pattern;
pub(crate) mod spec;

pub use spec::{Limits, SandboxSpec};

#[cfg(unix)]
pub mod bridge;
#[cfg(unix)]
pub mod bwrap;
#[cfg(unix)]
mod client;
#[cfg(unix)]
pub mod container;
#[cfg(unix)]
mod courier;
#[cfg(unix)]
mod folder;
#[cfg(unix)]
mod git;
#[cfg(unix)]
mod here;
#[cfg(unix)]
pub mod holder;
#[cfg(unix)]
mod kept;
#[cfg(unix)]
mod layers;
#[cfg(unix)]
mod members;
#[cfg(unix)]
mod names;
#[cfg(unix)]
pub mod outside;
#[cfg(unix)]
mod overlay;
#[cfg(unix)]
mod plan;
#[cfg(unix)]
pub mod relay;
#[cfg(unix)]
mod run;
#[cfg(unix)]
pub mod seatbelt;
#[cfg(unix)]
pub mod seccomp;
#[cfg(unix)]
mod ssh;
#[cfg(unix)]
mod streams;
#[cfg(unix)]
mod talk;
#[cfg(unix)]
mod wall;
#[cfg(unix)]
pub mod warden;

#[cfg(unix)]
pub(crate) use git::read as read_file;
#[cfg(unix)]
pub use {
    courier::Courier,
    folder::remove_tree,
    git::git_folders,
    here::{Sandbox, is_private_as_a_whole, run_sandboxed},
    holder::{Asked, PreparedContainer},
    overlay::Overlay,
    plan::Plan,
    run::{End, Live, Outcome, Prepared, Stop},
    ssh::{AskedRemote, PreparedRemote},
    streams::only_streams,
    talk::Talk,
    wall::RESULTS,
    warden::Warden,
};
