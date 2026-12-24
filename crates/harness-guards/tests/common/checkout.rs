//! A small checkout with a seal in the format of `scripts/harness_dev/ring0.py`. Every one is made by a test in a temporary folder. Nothing
//! here seals a real one.

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

pub fn hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The checkout and its folder, which is removed with it.
pub struct Checkout {
    _folder: tempfile::TempDir,
    pub root: PathBuf,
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
    pub fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        for (name, text) in FILES {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let rules = include_str!("../../../../policy/ring0.toml");
        fs::write(root.join("policy/ring0.toml"), rules).unwrap();
        Self {
            _folder: folder,
            root,
        }
    }

    pub fn write(&self, name: &str, text: &str) {
        let path = self.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    pub fn write_seal(&self, names: &[&str]) {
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

    pub fn sealed() -> Self {
        let checkout = Self::new();
        checkout.write_seal(&[
            "policy/ring0.toml",
            "crates/harness-kernel/src/main.rs",
            "crates/harness-guards/Cargo.toml",
            "Cargo.lock",
        ]);
        checkout
    }
}
