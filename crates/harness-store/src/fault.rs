//! Fault points of the store. A test kills the process at a named point (plan Appendix A, decision 0002).
//!
//! `HARNESS_FAULT=<name>` kills the process the first time it reaches that point, and
//! `HARNESS_FAULT=<name>:<n>` the n-th time. Only debug builds have the points: in a release build
//! every point is an empty function, so it costs nothing and cannot be triggered.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

/// The store's fault points, in the order a switch reaches them. The kernel lists them with its own.
pub const POINTS: &[&str] = &[
    "store.blob.after_write",
    "store.blob.after_rename",
    "store.blob.after_take",
    "store.switch.after_prepare",
    "store.switch.after_replace",
    "store.switch.after_switched",
];

/// The names of every fault point of this crate.
#[must_use]
pub const fn points() -> &'static [&'static str] {
    POINTS
}

#[cfg(debug_assertions)]
struct Spec {
    name: String,
    nth: u64,
}

#[cfg(debug_assertions)]
fn spec() -> Option<&'static Spec> {
    static SPEC: OnceLock<Option<Spec>> = OnceLock::new();
    SPEC.get_or_init(|| {
        let text = std::env::var("HARNESS_FAULT").ok()?;
        let (name, nth) = match text.rsplit_once(':') {
            Some((name, number)) => (name.to_string(), number.parse::<u64>().ok()?),
            None => (text, 1),
        };
        Some(Spec { name, nth })
    })
    .as_ref()
}

/// Reaches the fault point `name`. Kills the process with SIGKILL when the environment asks for it.
#[cfg(debug_assertions)]
pub fn point(name: &str) {
    static HITS: AtomicU64 = AtomicU64::new(0);
    let Some(spec) = spec() else {
        return;
    };
    if spec.name != name {
        return;
    }
    let hit = HITS.fetch_add(1, Ordering::SeqCst) + 1;
    if hit == spec.nth {
        // Nothing after this line runs: the test wants a crash, not an error.
        if nix::sys::signal::raise(nix::sys::signal::Signal::SIGKILL).is_err() {
            // The kill did not happen. Stop anyway, so the code never runs past the point.
            std::process::abort();
        }
    }
}

/// Release builds have no fault points: the body is empty on purpose.
#[cfg(not(debug_assertions))]
pub fn point(name: &str) {
    // intentionally empty: fault points exist only in debug builds; `name` is unused here
    let _ = name;
}
