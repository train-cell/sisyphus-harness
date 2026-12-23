//! The encrypted file for a machine without a store of its own: `$APP_HOME/secrets/vault.enc` (Appendix B, "Secrets").
//!
//! AES-256-GCM encrypts names and values together. Argon2id makes the key from a passphrase. Everything else in the file is
//! authenticated with it, so no byte can change without being noticed. An older copy of the whole file is still valid.

use super::{Inside, Secret, SecretName, SecretStore};
use crate::error::{Code, Result, TrustError, io_error};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use harness_protocol::canonical_json;
use nix::fcntl::{Flock, FlockArg, OFlag};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use zeroize::{ZeroizeOnDrop, Zeroizing};

const FORMAT: &str = "harness-vault";
const VERSION: u32 = 1;
const LARGEST: u64 = 1 << 20;
/// How long a program waits while another one writes.
const PATIENCE: Duration = Duration::from_secs(10);

/// How much work it is to try one passphrase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cost {
    memory_kib: u32,
    passes: u32,
}

impl Cost {
    /// For every machine that has 64 MiB to spare for a moment.
    pub const NORMAL: Self = Self {
        memory_kib: 64 * 1024,
        passes: 3,
    };
    /// The least that OWASP recommends for Argon2id. A file that asks for less is refused.
    pub const LOWEST: Self = Self {
        memory_kib: 19 * 1024,
        passes: 2,
    };
    const HIGHEST: Self = Self {
        memory_kib: 1024 * 1024,
        passes: 16,
    };
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kdf {
    name: String,
    memory_kib: u32,
    passes: u32,
    lanes: u32,
    salt: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    format: String,
    version: u32,
    kdf: Kdf,
    nonce: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    format: String,
    version: u32,
    kdf: Kdf,
    nonce: String,
    data: String,
}

/// An open vault. It keeps the key and never the passphrase.
pub struct VaultStore {
    path: PathBuf,
    kdf: Kdf,
    key: Zeroizing<[u8; 32]>,
}

impl ZeroizeOnDrop for VaultStore {}

impl fmt::Debug for VaultStore {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("VaultStore")
    }
}

fn damaged(why: &str) -> TrustError {
    TrustError::new(
        Code::SecretStore,
        format!("the vault cannot be used: {why}"),
    )
}

fn locked() -> TrustError {
    TrustError::new(
        Code::VaultLocked,
        "the vault does not open: the passphrase is another one, or the file was changed",
    )
}

fn failed(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SecretStore,
        "the vault cannot be read or written",
        error,
    )
}

impl Kdf {
    fn new(cost: Cost) -> Self {
        let salt: [u8; 16] = rand::random();
        Self {
            name: "argon2id".to_owned(),
            memory_kib: cost.memory_kib,
            passes: cost.passes,
            lanes: 1,
            salt: STANDARD.encode(salt),
        }
    }

    /// The key for a passphrase. The numbers come from the file, so they are checked before any work is done.
    fn key(&self, passphrase: &Secret) -> Result<Zeroizing<[u8; 32]>> {
        let is_fit = self.name == "argon2id"
            && (Cost::LOWEST.memory_kib..=Cost::HIGHEST.memory_kib).contains(&self.memory_kib)
            && (Cost::LOWEST.passes..=Cost::HIGHEST.passes).contains(&self.passes)
            && self.lanes == 1;
        let salt = STANDARD
            .decode(&self.salt)
            .ok()
            .filter(|salt| salt.len() == 16);
        let (true, Some(salt)) = (is_fit, salt) else {
            return Err(damaged("its settings are not those of a vault"));
        };
        let params = Params::new(self.memory_kib, self.passes, self.lanes, Some(32))
            .map_err(|_| damaged("its settings do not fit"))?;
        let mut key = Zeroizing::new([0; 32]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(passphrase.expose(), &salt, key.as_mut())
            .map_err(|_| damaged("there is no memory for the key"))?;
        Ok(key)
    }
}

type Secrets = BTreeMap<SecretName, Secret>;

/// Names and values in a row, each with its length before it. One block of memory of the right size, so nothing is copied.
fn packed(secrets: &Secrets) -> Zeroizing<Vec<u8>> {
    let size = secrets
        .iter()
        .map(|(name, secret)| 8 + name.as_str().len() + secret.expose().len())
        .sum();
    let mut out = Zeroizing::new(Vec::with_capacity(size));
    for (name, secret) in secrets {
        for part in [name.as_str().as_bytes(), secret.expose()] {
            // A name has 64 bytes at most and a secret 64 KiB.
            out.extend_from_slice(&u32::try_from(part.len()).unwrap_or(u32::MAX).to_be_bytes());
            out.extend_from_slice(part);
        }
    }
    out
}

fn unpacked(mut rest: &[u8]) -> Option<Secrets> {
    let mut part = || -> Option<Option<Vec<u8>>> {
        if rest.is_empty() {
            return Some(None);
        }
        let (length, after) = rest.split_first_chunk::<4>()?;
        let length = usize::try_from(u32::from_be_bytes(*length)).ok()?;
        let (own, after) = after.split_at_checked(length)?;
        rest = after;
        Some(Some(own.to_vec()))
    };
    let mut found = Secrets::new();
    while let Some(name) = part()? {
        let name = SecretName::stored(std::str::from_utf8(&name).ok()?).ok()?;
        found.insert(name, Secret::new(part()??).ok()?);
    }
    Some(found)
}

/// The text that is authenticated with the data: everything else in the file.
fn header_text(kdf: &Kdf, nonce: &str) -> Result<String> {
    let header = Header {
        format: FORMAT.to_owned(),
        version: VERSION,
        kdf: kdf.clone(),
        nonce: nonce.to_owned(),
    };
    let header =
        serde_json::to_value(header).map_err(|_| damaged("its settings cannot be written"))?;
    Ok(canonical_json(&header))
}

/// Reads the file when it is there, a plain file of this user, and closed for everybody else.
fn load(path: &Path) -> Result<Option<Content>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
        .open(path);
    let file = match file {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(failed(&error)),
    };
    let meta = file.metadata().map_err(|error| failed(&error))?;
    if !meta.is_file() || meta.uid() != nix::unistd::getuid().as_raw() {
        return Err(damaged("it is no file of this user"));
    }
    if meta.mode() & 0o077 != 0 {
        return Err(damaged("others can open it; its mode must be 0600"));
    }
    if meta.len() > LARGEST {
        return Err(damaged("it is too large"));
    }
    let mut text = String::new();
    file.take(LARGEST)
        .read_to_string(&mut text)
        .map_err(|error| failed(&error))?;
    let content: Content =
        serde_json::from_str(&text).map_err(|_| damaged("it is not complete or was changed"))?;
    if content.format != FORMAT || content.version != VERSION {
        return Err(damaged("another version of the program wrote it"));
    }
    Ok(Some(content))
}

impl VaultStore {
    /// Opens a vault or prepares a new one, which is written with the first secret. This takes about a second on purpose.
    pub fn open(path: &Path, passphrase: &Secret) -> Result<Self> {
        Self::open_with(path, passphrase, Cost::NORMAL)
    }

    /// The same with another cost for a new vault. An old one keeps its own.
    pub fn open_with(path: &Path, passphrase: &Secret, cost: Cost) -> Result<Self> {
        let content = load(path)?;
        let kdf = content
            .as_ref()
            .map_or_else(|| Kdf::new(cost), |content| content.kdf.clone());
        let vault = Self {
            path: path.to_path_buf(),
            key: kdf.key(passphrase)?,
            kdf,
        };
        if let Some(content) = content {
            vault.decrypt(&content)?;
        }
        Ok(vault)
    }

    fn cipher(&self) -> Aes256Gcm {
        Aes256Gcm::new(&Key::<Aes256Gcm>::from(*self.key))
    }

    fn decrypt(&self, content: &Content) -> Result<Secrets> {
        if content.kdf != self.kdf {
            return Err(locked());
        }
        let decode = |text: &str| STANDARD.decode(text).map_err(|_| damaged("it was changed"));
        let nonce: [u8; 12] = decode(&content.nonce)?
            .try_into()
            .map_err(|_| damaged("it was changed"))?;
        let header = header_text(&content.kdf, &content.nonce)?;
        let payload = Payload {
            msg: &decode(&content.data)?,
            aad: header.as_bytes(),
        };
        let plain = self
            .cipher()
            .decrypt(&Nonce::from(nonce), payload)
            .map_err(|_| locked())?;
        unpacked(&Zeroizing::new(plain)).ok_or_else(|| damaged("its content has another form"))
    }

    fn all(&self) -> Result<Secrets> {
        load(&self.path)?.map_or_else(|| Ok(Secrets::new()), |content| self.decrypt(&content))
    }

    /// Writes a new file beside the old one and then puts it in its place, so there is always one whole vault.
    fn write(&self, folder: &Path, secrets: &Secrets) -> Result<()> {
        // A new nonce for every write: with 96 random bits a repetition is out of the question for any number of writes here.
        let nonce: [u8; 12] = rand::random();
        let nonce_text = STANDARD.encode(nonce);
        let header = header_text(&self.kdf, &nonce_text)?;
        let plain = packed(secrets);
        let payload = Payload {
            msg: &plain,
            aad: header.as_bytes(),
        };
        let data = self
            .cipher()
            .encrypt(&Nonce::from(nonce), payload)
            .map_err(|_| damaged("it cannot be encrypted"))?;
        let content = Content {
            format: FORMAT.to_owned(),
            version: VERSION,
            kdf: self.kdf.clone(),
            nonce: nonce_text,
            data: STANDARD.encode(data),
        };
        let text = serde_json::to_string(&content).map_err(|_| damaged("it cannot be written"))?;
        if text.len() as u64 > LARGEST {
            return Err(damaged("there is no room for one more secret of this size"));
        }
        // The library makes such a file with mode 0600 and removes it again when a step fails.
        let mut file = tempfile::Builder::new()
            .prefix(".vault-")
            .tempfile_in(folder)
            .map_err(|error| failed(&error))?;
        file.write_all(text.as_bytes())
            .map_err(|error| failed(&error))?;
        file.as_file().sync_all().map_err(|error| failed(&error))?;
        file.persist(&self.path)
            .map_err(|error| failed(&error.error))?;
        File::open(folder)
            .and_then(|folder| folder.sync_all())
            .map_err(|error| failed(&error))
    }

    /// Reads, changes and writes while no other program does.
    fn change<T>(&self, how: impl FnOnce(&mut Secrets) -> (bool, T)) -> Result<T> {
        let folder = self
            .path
            .parent()
            .ok_or_else(|| damaged("its path has no folder"))?;
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)
            .map_err(|error| failed(&error))?;
        let mut lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(OFlag::O_NOFOLLOW.bits())
            .open(self.path.with_extension("lock"))
            .map_err(|error| failed(&error))?;
        let start = Instant::now();
        let _held = loop {
            match Flock::lock(lock, FlockArg::LockExclusiveNonblock) {
                Ok(held) => break held,
                Err((file, _)) if start.elapsed() < PATIENCE => lock = file,
                Err(_) => return Err(damaged("another program holds it")),
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        let mut secrets = self.all()?;
        let (is_changed, answer) = how(&mut secrets);
        if is_changed {
            // A link in the place of the vault was refused above, when it was read.
            self.write(folder, &secrets)?;
        }
        Ok(answer)
    }
}

impl SecretStore for VaultStore {
    fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        self.change(|secrets| {
            secrets.insert(name.clone(), secret);
            (true, ())
        })
    }

    fn delete(&self, name: &SecretName) -> Result<bool> {
        if fs::symlink_metadata(&self.path).is_err() {
            return Ok(false);
        }
        self.change(|secrets| {
            let was_there = secrets.remove(name).is_some();
            (was_there, was_there)
        })
    }

    fn read(&self, name: &SecretName, _: &Inside) -> Result<Option<Secret>> {
        Ok(self.all()?.remove(name))
    }
}
