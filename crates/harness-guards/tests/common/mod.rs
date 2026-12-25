//! A private app home for one test.
#![allow(dead_code, reason = "each test program uses a part of this")]

pub mod checkout;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub struct Home {
    folder: tempfile::TempDir,
}

pub fn mode(path: &Path, mode: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

impl Home {
    /// An app home as the kernel makes it: `config/` is there and private.
    pub fn new() -> Self {
        let home = Self {
            folder: tempfile::tempdir().unwrap(),
        };
        fs::create_dir(home.path().join("config")).unwrap();
        mode(home.path(), 0o700);
        mode(&home.path().join("config"), 0o700);
        home
    }

    pub fn path(&self) -> &Path {
        self.folder.path()
    }

    pub fn config(&self, name: &str) -> PathBuf {
        self.path().join("config").join(name)
    }

    /// Writes a settings file as the owner would, with mode 0600.
    pub fn write(&self, name: &str, text: impl AsRef<[u8]>) -> PathBuf {
        let path = self.config(name);
        fs::write(&path, text).unwrap();
        mode(&path, 0o600);
        path
    }
}

pub mod budget;
pub mod ledger;
