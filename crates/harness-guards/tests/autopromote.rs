//! The owner's switch for automatic promotion and the seal of Ring 0 that it needs (plan §6.3, Appendix B).
//! Every home and every checkout here is made by the test. Nothing seals or switches on a real one.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{Home, mode};
use harness_guards::autopromote::{Asker, AutoPromote};
use harness_guards::seal;
use harness_guards::{Code, Fault};
use harness_protocol::contracts_generated::rpc_generated::PrincipalKind;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

fn hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A small checkout with a seal in the format of `scripts/harness_dev/ring0.py`.
struct Checkout {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

const FILES: [(&str, &str); 6] = [
    ("policy/ring0.toml", ""),
    ("crates/harness-kernel/src/main.rs", "fn main() {}\n"),
    ("crates/harness-guards/Cargo.toml", "[package]\n"),
    ("Cargo.lock", "version = 4\n"),
    ("docs/σημείωση.md", "free\n"),
    ("crates/harness-edit/src/lib.rs", "free\n"),
];

impl Checkout {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        for (name, text) in FILES {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let rules = include_str!("../../../policy/ring0.toml");
        fs::write(root.join("policy/ring0.toml"), rules).unwrap();
        Self {
            _folder: folder,
            root,
        }
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn write_seal(&self, names: &[&str]) {
        let lines: BTreeMap<&str, String> = names
            .iter()
            .map(|name| (*name, hex(&fs::read(self.root.join(name)).unwrap())))
            .collect();
        let text: String = lines
            .iter()
            .map(|(name, digest)| format!("{digest}  {name}\n"))
            .collect();
        self.write("policy/RING0.sha256", &text);
    }

    fn sealed() -> Self {
        let checkout = Self::new();
        checkout.write_seal(&[
            "policy/ring0.toml",
            "crates/harness-kernel/src/main.rs",
            "crates/harness-guards/Cargo.toml",
            "Cargo.lock",
        ]);
        checkout
    }

    fn refused(&self, what: &str) -> String {
        let error = seal::check(&self.root).unwrap_err();
        assert_eq!(error.code(), Code::Ring0Unsealed, "{what}");
        error.message().to_owned()
    }
}

fn owner() -> Asker {
    Asker {
        kind: PrincipalKind::Owner,
        is_local: true,
    }
}

fn switch(home: &Home, checkout: Option<&Path>) -> AutoPromote {
    AutoPromote::of(home.path(), checkout.map(Path::to_path_buf))
}

#[test]
fn a_whole_checkout_matches_its_seal() {
    let checkout = Checkout::sealed();
    assert_eq!(seal::check(&checkout.root).unwrap().files, 4);
    // What is free may change, and what git ignores is not part of the checkout.
    checkout.write("docs/σημείωση.md", "άλλο\n");
    checkout.write("node_modules/x/setup.cfg", "ignored");
    checkout.write(".venv/lib/conftest.py", "ignored");
    // These two are Ring 0, and each computer has its own ones.
    checkout.write(".cache/target/debug/harness-kernel", "built here");
    fs::create_dir(checkout.root.join(".venv/bin")).unwrap();
    symlink("/usr/bin/true", checkout.root.join(".venv/bin/python")).unwrap();
    checkout.write("crates/harness-kernel/target/debug/x", "ignored");
    checkout.write("crates/harness-kernel/.DS_Store", "ignored");
    seal::check(&checkout.root).unwrap();
}

#[test]
fn any_difference_from_the_seal_counts() {
    let checkout = Checkout::new();
    assert!(checkout.refused("no seal").contains("not sealed"));

    let checkout = Checkout::sealed();
    checkout.write("crates/harness-kernel/src/main.rs", "fn main() { }\n");
    assert!(checkout.refused("changed").contains("changed"));

    let checkout = Checkout::sealed();
    fs::remove_file(checkout.root.join("Cargo.lock")).unwrap();
    assert!(checkout.refused("missing").contains("missing"));

    for new in [
        "crates/harness-kernel/build.rs",
        "Crates/Harness-Kernel/src/x.rs",
        ".cargo/config.toml",
        "crates/harness-edit/.cargo/config.toml",
        "docs/conftest.py",
        "policy/δικό_μου.toml",
    ] {
        let checkout = Checkout::sealed();
        checkout.write(new, "new");
        assert!(checkout.refused(new).contains("new"), "{new}");
    }
}

#[test]
fn a_link_in_ring_0_breaks_the_seal() {
    // The content is the same, but whoever owns the other place can change it later.
    let checkout = Checkout::sealed();
    let file = checkout.root.join("Cargo.lock");
    fs::rename(&file, checkout.root.join("docs/lock")).unwrap();
    symlink("docs/lock", &file).unwrap();
    checkout.refused("a linked file");

    let checkout = Checkout::sealed();
    let folder = checkout.root.join("crates/harness-kernel");
    fs::rename(&folder, checkout.root.join("docs/kernel")).unwrap();
    symlink("../docs/kernel", &folder).unwrap();
    checkout.refused("a linked folder");

    let checkout = Checkout::sealed();
    let seal = checkout.root.join("policy/RING0.sha256");
    fs::rename(&seal, checkout.root.join("docs/seal")).unwrap();
    symlink("../docs/seal", &seal).unwrap();
    checkout.refused("a linked seal");
}

#[test]
fn a_seal_that_is_no_list_of_ring_0_is_none() {
    let line = format!("{}  Cargo.lock\n", hex(b"version = 4\n"));
    for text in [
        "",
        "\n",
        "sealed\n",
        &line,
        &format!("{line}{line}"),
        &line.replace("  ", " "),
        &line.to_uppercase(),
        &format!("{}  ../../etc/hosts\n", "0".repeat(64)),
        &format!("{}  /etc/hosts\n", "0".repeat(64)),
    ] {
        let checkout = Checkout::sealed();
        checkout.write("policy/RING0.sha256", text);
        checkout.refused(text);
    }
}

#[test]
fn the_switch_starts_off_and_only_the_owner_at_this_computer_turns_it_on() {
    let home = Home::new();
    let checkout = Checkout::sealed();
    let switch = switch(&home, Some(&checkout.root));
    let status = switch.status();
    assert!(!status.switched_on && !status.may_promote);
    assert_eq!(status.fault, Some(Fault::Missing));
    assert_eq!(switch.allows().unwrap_err().code(), Code::AutopromoteOff);

    for kind in [
        PrincipalKind::System,
        PrincipalKind::Worker,
        PrincipalKind::Device,
        PrincipalKind::Channel,
        PrincipalKind::Cron,
    ] {
        let asker = Asker {
            kind,
            is_local: true,
        };
        assert_eq!(switch.set(asker, true).unwrap_err().code(), Code::Denied);
    }
    let far = Asker {
        kind: PrincipalKind::Owner,
        is_local: false,
    };
    assert_eq!(switch.set(far, true).unwrap_err().code(), Code::Denied);
    assert!(!home.config("autopromote.json").exists());

    let status = switch.set(owner(), true).unwrap();
    assert!(status.switched_on && status.may_promote);
    switch.allows().unwrap();
    // Everybody who works for the owner may stop it.
    let system = Asker {
        kind: PrincipalKind::System,
        is_local: true,
    };
    assert!(!switch.set(system, false).unwrap().switched_on);
    assert_eq!(switch.allows().unwrap_err().code(), Code::AutopromoteOff);
}

#[test]
fn without_a_seal_it_cannot_be_turned_on_and_does_not_work() {
    let home = Home::new();
    let unsealed = Checkout::new();
    for checkout in [None, Some(unsealed.root.as_path())] {
        let switch = switch(&home, checkout);
        assert_eq!(
            switch.set(owner(), true).unwrap_err().code(),
            Code::Ring0Unsealed
        );
        assert!(!home.config("autopromote.json").exists());
        // Off needs no seal.
        assert!(!switch.set(owner(), false).unwrap().switched_on);
        fs::remove_file(home.config("autopromote.json")).unwrap();
    }
    // It was on, and then a file of Ring 0 changes: from this moment it does not work.
    let checkout = Checkout::sealed();
    let switch = switch(&home, Some(&checkout.root));
    switch.set(owner(), true).unwrap();
    checkout.write("Cargo.lock", "version = 5\n");
    let status = switch.status();
    assert!(status.switched_on && !status.may_promote);
    assert_eq!(switch.allows().unwrap_err().code(), Code::Ring0Unsealed);
}

#[test]
fn a_damaged_or_open_file_is_off() {
    let checkout = Checkout::sealed();
    for text in [
        "",
        "true",
        "[true]",
        r#"{"enabled":"true"}"#,
        r#"{"enabled":true,"enabled":true}"#,
        r#"{"enabled":true,"x":1}"#,
    ] {
        let home = Home::new();
        home.write("autopromote.json", text);
        let switch = switch(&home, Some(&checkout.root));
        assert_eq!(switch.allows().unwrap_err().code(), Code::AutopromoteOff);
    }
    let home = Home::new();
    let file = home.write("autopromote.json", r#"{"enabled":true}"#);
    let switch = switch(&home, Some(&checkout.root));
    switch.allows().unwrap();
    mode(&file, 0o666);
    assert_eq!(switch.allows().unwrap_err().code(), Code::AutopromoteOff);
}

/// The real checkout of this test has no seal. If somebody seals it, this test tells the truth of that day.
#[test]
fn the_check_agrees_with_the_seal_file_of_this_checkout() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .unwrap();
    if !root.join("policy/RING0.sha256").exists() {
        assert_eq!(seal::check(root).unwrap_err().code(), Code::Ring0Unsealed);
    }
    assert_eq!(
        seal::checkout_of(&root.join("crates")),
        Some(root.to_path_buf())
    );
    assert_eq!(seal::checkout_of(Path::new("/usr/bin")), None);
}
