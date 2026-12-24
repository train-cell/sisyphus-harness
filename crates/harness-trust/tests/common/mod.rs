//! The programs that the tests start: the probe, which is also the warden of their sandboxes.
#![allow(dead_code, reason = "not every test uses all of it")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

pub mod scene;

use harness_trust::sandbox::Warden;
use std::fs;
use std::path::{Path, PathBuf};

/// The probe program. It is an example: `cargo test -p harness-trust` builds it into `<target>/debug/examples`.
pub fn probe_path() -> PathBuf {
    let target = std::env::var_os("CARGO_TARGET_DIR").map_or_else(
        || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target"),
        PathBuf::from,
    );
    let probe = target.join("debug/examples/trust-probe");
    assert!(
        probe.exists(),
        "the probe is missing: run `cargo test -p harness-trust`, which builds examples"
    );
    // `cargo test --test NAME` does not build examples, and an old probe would answer for a new one.
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/trust-probe.rs");
    let changed = |path: &Path| fs::metadata(path).unwrap().modified().unwrap();
    assert!(
        changed(&probe) >= changed(&source),
        "the probe is older than its source: run `cargo build -p harness-trust --example trust-probe`"
    );
    probe.canonicalize().unwrap()
}

/// The kernel starts itself as the warden. A test program cannot, so the probe is it, with the same function.
pub fn warden() -> Warden {
    Warden::at(&probe_path())
}
