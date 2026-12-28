//! Secrets go in and never come out (Appendix B, "Secrets"). A caller can store one, delete it and ask whether it is there.
//! Only the broker uses it, for a request that it has checked, `proxy` for the way through the network of a company, `sandbox::outside` for a
//! program to which the owner gives it, and `webhook` to say whether a signature fits.

pub mod broker;
#[cfg(unix)]
mod command;
#[cfg(unix)]
mod git;
#[cfg(unix)]
mod leads;
#[cfg(debug_assertions)]
mod memory;
mod proxy;
mod store;
#[cfg(unix)]
mod vault;
mod webhook;

#[cfg(unix)]
pub use command::{Fetched, KeyCommand};
#[cfg(unix)]
pub use git::of_git;
#[cfg(unix)]
pub(crate) use leads::leads_into;
#[cfg(debug_assertions)]
pub use memory::MemoryStore;
pub use proxy::proxy_password;
pub(crate) use store::needed;
pub use store::{Inside, OsStore, SecretStatus, SecretStore, redactor, redactor_with};
#[cfg(unix)]
pub use vault::{Cost, VaultStore};
pub use webhook::{SignedWebhook, verify_webhook};

use crate::error::{Code, Result, TrustError};
use std::fmt;
use zeroize::{ZeroizeOnDrop, Zeroizing};

const SHORTEST: usize = 8;
const LONGEST: usize = 64 * 1024;

/// A secret value. It cannot be printed, compared, copied or turned into JSON, and its memory is cleared when it is dropped.
///
/// ```compile_fail
/// let secret = harness_trust::secrets::Secret::new(b"not a real one".to_vec()).unwrap();
/// let bytes: &[u8] = secret.expose(); // private
/// ```
/// ```compile_fail
/// let secret = harness_trust::secrets::Secret::new(b"not a real one".to_vec()).unwrap();
/// println!("{secret}"); // no `Display`
/// ```
pub struct Secret(Zeroizing<Vec<u8>>);

impl ZeroizeOnDrop for Secret {}

impl Secret {
    /// Takes over the bytes of a secret: a text of one line without space at its ends. What is refused is cleared too.
    pub fn new(bytes: Vec<u8>) -> Result<Self> {
        let bytes = Zeroizing::new(bytes);
        let is_fit = (SHORTEST..=LONGEST).contains(&bytes.len())
            && std::str::from_utf8(&bytes)
                .is_ok_and(|text| text.trim() == text && !text.chars().any(char::is_control));
        if is_fit {
            Ok(Self(bytes))
        } else {
            Err(TrustError::new(
                Code::SecretInvalid,
                "a secret is one line of 8 characters or more, without spaces around it",
            ))
        }
    }

    /// The bytes, for this crate only.
    pub(crate) fn expose(&self) -> &[u8] {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("***")
    }
}

/// The name of a stored secret, like `openrouter`. It is no secret.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SecretName(String);

/// Before the names of this crate's own secrets. `SecretName::new` refuses the colon, so nobody outside can name one of them:
/// not to replace it, not to remove it, and not to send it to a provider.
#[cfg(unix)]
const OWN: &str = "own:";

impl SecretName {
    /// Small letters, digits, `.`, `_` and `-`, beginning with a letter or a digit, 64 at most.
    pub fn new(name: &str) -> Result<Self> {
        let is_plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
        let is_fit = name.len() <= 64
            && name.bytes().next().is_some_and(is_plain)
            && name
                .bytes()
                .all(|byte| is_plain(byte) || matches!(byte, b'.' | b'_' | b'-'));
        if is_fit {
            Ok(Self(name.to_owned()))
        } else {
            Err(TrustError::new(
                Code::InvalidInput,
                "the name of a secret has small letters, digits, dots and dashes",
            ))
        }
    }

    /// The name of a secret that only this crate uses.
    #[cfg(unix)]
    pub(crate) fn own(name: &str) -> Result<Self> {
        Self::new(name).map(|name| Self(format!("{OWN}{}", name.0)))
    }

    /// A name as it is in a store: one from outside or one of this crate.
    #[cfg(unix)]
    pub(crate) fn stored(name: &str) -> Result<Self> {
        name.strip_prefix(OWN)
            .map_or_else(|| Self::new(name), Self::own)
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
