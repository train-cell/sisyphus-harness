//! The programs that the tests start: the probe, which is also the warden of their sandboxes.
#![allow(dead_code, reason = "not every test uses all of it")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

pub mod daemon;
pub mod other;
pub mod scene;

use harness_trust::sandbox::Warden;
use nix::fcntl::{OFlag, openat};
use nix::sys::stat::{Mode, fchmod, mkdirat};
use nix::unistd::symlinkat;
use std::fs::{self, File, Permissions};
use std::os::unix::fs::PermissionsExt;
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

/// Folders in each other, more than a path has room for, and into the last one nobody may look. Each new one gets the ones before it, so no
/// path here is long.
pub fn deep(at: &Path, levels: u32) {
    let (whole, next) = (at.join("d"), at.join("next"));
    let last = whole.join("last");
    fs::create_dir_all(&last).unwrap();
    fs::write(last.join("αρχείο"), "x").unwrap();
    fs::set_permissions(&last, Permissions::from_mode(0o000)).unwrap();
    for _ in 0..levels {
        fs::create_dir(&next).unwrap();
        fs::rename(&whole, next.join("d")).unwrap();
        fs::rename(&next, &whole).unwrap();
    }
}

/// Folders and files whose names are as long as the disk takes them, so that no path reaches the last one. The first folder lies directly in
/// `at`. Each one is made in its open folder, as a command does it that goes there step by step. A link beside them shows `outside`.
pub fn long_names(at: &Path, outside: &Path) {
    let longest = if cfg!(target_os = "macos") { 255 } else { 85 };
    for letter in ["α", "Ώ", "長"] {
        let name = letter.repeat(longest);
        let mut here = File::open(at).unwrap();
        for _ in 0..4 {
            mkdirat(&here, name.as_str(), Mode::S_IRWXU).unwrap();
            let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY;
            here = openat(&here, name.as_str(), flags, Mode::empty())
                .unwrap()
                .into();
            let file = format!("{}x", letter.repeat(longest - 1));
            let flags = OFlag::O_CREAT | OFlag::O_WRONLY;
            drop(openat(&here, file.as_str(), flags, Mode::S_IRUSR).unwrap());
            symlinkat(outside, &here, "σύνδεσμος").unwrap();
        }
        fchmod(&here, Mode::empty()).unwrap();
    }
}
