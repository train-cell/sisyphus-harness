//! Where this kernel keeps secrets (plan Appendix B, "Secrets"): the store of the system, or the encrypted file below
//! `$APP_HOME/secrets/` with a passphrase from a private file. A debug build keeps them in memory unless it is told otherwise,
//! so no test can reach the keychain of whoever runs it.

use harness_store::fsx;
use harness_trust::secrets::{
    MemoryStore, OsStore, Secret, SecretName, SecretStatus, SecretStore, VaultStore,
};
use harness_trust::{Code, Result, TrustError};
use nix::fcntl::OFlag;
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// A store as the command line names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Kind {
    /// The keychain of macOS or the Secret Service of Linux.
    System,
    /// The encrypted file, for a computer without the first one.
    Vault,
    /// Nothing is kept after the kernel ends. Only debug builds have it.
    Memory,
}

impl Kind {
    /// The store of a kernel that is not told which one.
    #[must_use]
    pub const fn of_this_build() -> Self {
        if cfg!(debug_assertions) {
            Self::Memory
        } else {
            Self::System
        }
    }
}

/// The place that was chosen at the start. It is opened when it is needed first, because a keychain may ask a person.
#[derive(Debug)]
pub struct SecretPlace {
    kind: Kind,
    passphrase_file: Option<PathBuf>,
    folder: PathBuf,
    opened: Mutex<Option<Arc<dyn SecretStore>>>,
}

/// The names of the secrets that this kernel has stored. The stores cannot list them, and the output of a command is only
/// clean when it was compared with every one. A name is no secret.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Names {
    names: Vec<String>,
}

const LONGEST_FILE: u64 = 64 * 1024;

fn refused(code: Code, why: &str) -> TrustError {
    TrustError::new(code, why)
}

/// A small file that only this user can read or change, or nothing when it is not there.
fn private_text(path: &Path) -> Result<Option<Vec<u8>>> {
    let bad = || {
        refused(
            Code::SecretStore,
            "a file beside the secrets is not private",
        )
    };
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(bad()),
    };
    let meta = file.metadata().map_err(|_| bad())?;
    let is_private = meta.is_file()
        && meta.uid() == nix::unistd::getuid().as_raw()
        && meta.mode() & 0o077 == 0
        && meta.len() <= LONGEST_FILE;
    if !is_private {
        return Err(bad());
    }
    let mut text = Vec::new();
    file.take(LONGEST_FILE)
        .read_to_end(&mut text)
        .map_err(|_| bad())?;
    Ok(Some(text))
}

impl SecretPlace {
    #[must_use]
    pub fn new(folder: PathBuf, kind: Kind, passphrase_file: Option<PathBuf>) -> Self {
        Self {
            kind,
            passphrase_file,
            folder,
            opened: Mutex::new(None),
        }
    }

    #[must_use]
    pub const fn kind(&self) -> Kind {
        self.kind
    }

    pub fn open(&self) -> Result<Arc<dyn SecretStore>> {
        let mut opened = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(store) = opened.as_ref() {
            return Ok(Arc::clone(store));
        }
        let store: Arc<dyn SecretStore> = match self.kind {
            Kind::Memory if cfg!(debug_assertions) => Arc::new(MemoryStore::default()),
            Kind::Memory => {
                return Err(refused(
                    Code::SecretStore,
                    "this build does not keep secrets in memory",
                ));
            }
            Kind::System if OsStore::is_there() => Arc::new(OsStore::new()),
            Kind::System => {
                return Err(refused(
                    Code::SecretStore,
                    "this computer has no store for secrets; start the kernel with --secret-store vault",
                ));
            }
            Kind::Vault => Arc::new(self.vault()?),
        };
        *opened = Some(Arc::clone(&store));
        Ok(store)
    }

    fn vault(&self) -> Result<VaultStore> {
        let missing = || {
            refused(
                Code::VaultLocked,
                "the vault needs a private file with its passphrase (--vault-passphrase-file)",
            )
        };
        let path = self.passphrase_file.as_deref().ok_or_else(missing)?;
        let mut text = private_text(path)?.ok_or_else(missing)?;
        while text
            .last()
            .is_some_and(|byte| matches!(byte, b'\n' | b'\r'))
        {
            text.pop();
        }
        VaultStore::open(&self.folder.join("vault.enc"), &Secret::new(text)?)
    }

    fn names_file(&self) -> PathBuf {
        self.folder.join("names.json")
    }

    fn names(&self) -> Result<Names> {
        let damaged = || {
            refused(
                Code::SecretStore,
                "the list of the names of the secrets is damaged",
            )
        };
        match private_text(&self.names_file())? {
            None => Ok(Names::default()),
            Some(text) => serde_json::from_slice(&text).map_err(|_| damaged()),
        }
    }

    /// Stores a secret. Its name is written down first: a name too many does no harm, and a missing one would let the secret
    /// through in the output of a command.
    pub fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        let store = self.open()?;
        let _one_at_a_time = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        self.write_down(name, || Ok(true))?;
        store.set(name, secret)
    }

    /// The store, for whoever uses this secret now. The store of the system is one for all homes of a person, so another home can have
    /// stored it, and from now on its name stands here too. A name without a secret is not written down: the list has an end.
    pub fn open_for(&self, name: &SecretName) -> Result<Arc<dyn SecretStore>> {
        let store = self.open()?;
        let _one_at_a_time = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        self.write_down(name, || Ok(store.status(name)? == SecretStatus::Present))?;
        Ok(store)
    }

    /// `is_wanted` is asked only for a name that does not stand here yet.
    fn write_down(
        &self,
        name: &SecretName,
        is_wanted: impl FnOnce() -> Result<bool>,
    ) -> Result<()> {
        let mut names = self.names()?;
        if names.names.iter().any(|known| known == name.as_str()) || !is_wanted()? {
            return Ok(());
        }
        names.names.push(name.as_str().to_owned());
        let text = serde_json::to_vec(&names)
            .map_err(|_| refused(Code::Internal, "the names cannot be written"))?;
        fsx::atomic_write(&self.names_file(), &text, fsx::PRIVATE_FILE)
            .map_err(|_| refused(Code::SecretStore, "the names cannot be written"))
    }

    /// Every secret that is stored now, by name.
    pub fn stored(&self) -> Result<Vec<SecretName>> {
        let names = self.names()?.names;
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let store = self.open()?;
        let mut found = Vec::new();
        for name in &names {
            let name = SecretName::new(name)?;
            if store.status(&name)? == SecretStatus::Present {
                found.push(name);
            }
        }
        Ok(found)
    }
}
