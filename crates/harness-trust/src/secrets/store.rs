//! Where secrets are kept: the store of the system, an encrypted file, or the memory of a test.

use super::{Secret, SecretName};
use crate::error::{Code, Result, TrustError};
use crate::redact::Redactor;
use harness_protocol::brand::BUNDLE_ID;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Mutex, PoisonError};

/// The answer to `trust.secret_status`. It says nothing about the value, not even its length.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretStatus {
    Present,
    Missing,
}

/// Needed to read a store. Only this crate can make one.
pub struct Inside(pub(super) ());

/// A place for secrets.
pub trait SecretStore: Send + Sync + fmt::Debug {
    /// Stores a value, also over an older one.
    fn set(&self, name: &SecretName, secret: Secret) -> Result<()>;
    /// Removes a value. The answer says whether there was one.
    fn delete(&self, name: &SecretName) -> Result<bool>;
    /// For the broker and the redactor. What comes back cannot be looked into.
    fn read(&self, name: &SecretName, inside: &Inside) -> Result<Option<Secret>>;

    fn status(&self, name: &SecretName) -> Result<SecretStatus> {
        let found = self.read(name, &Inside(()))?;
        Ok(if found.is_some() {
            SecretStatus::Present
        } else {
            SecretStatus::Missing
        })
    }
}

/// The secret with this name, or `ERR_SECRET_MISSING`.
pub(crate) fn needed(store: &dyn SecretStore, name: &SecretName) -> Result<Secret> {
    store.read(name, &Inside(()))?.ok_or_else(|| {
        TrustError::new(
            Code::SecretMissing,
            format!("the secret {} is not stored", name.as_str()),
        )
    })
}

/// A redactor that knows the secrets with these names. When one is missing or cannot be read there is no redactor, because
/// nobody could say what comes through.
pub fn redactor(store: &dyn SecretStore, names: &[SecretName]) -> Result<Redactor> {
    redactor_with(store, names, Vec::new())
}

/// The same, and it knows some that are not stored too.
pub fn redactor_with(
    store: &dyn SecretStore,
    names: &[SecretName],
    more: Vec<Secret>,
) -> Result<Redactor> {
    let mut secrets = more;
    for name in names {
        secrets.push(needed(store, name)?);
    }
    Ok(Redactor::new(&secrets))
}

/// Keeps secrets for the life of the program. For tests, and for a run without any store.
#[derive(Default)]
pub struct MemoryStore(Mutex<BTreeMap<SecretName, Secret>>);

impl fmt::Debug for MemoryStore {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("MemoryStore")
    }
}

impl SecretStore for MemoryStore {
    fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.clone(), secret);
        Ok(())
    }

    fn delete(&self, name: &SecretName) -> Result<bool> {
        Ok(self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(name)
            .is_some())
    }

    fn read(&self, name: &SecretName, _: &Inside) -> Result<Option<Secret>> {
        Ok(self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .map(Secret::again))
    }
}

/// The keychain of macOS or the Secret Service of Linux. A call can wait for a person who unlocks it, so it does not belong
/// on a thread that others wait for.
#[derive(Debug, Clone, Copy, Default)]
pub struct OsStore;

/// The errors of the library can hold the bytes of the secret itself. So their text goes nowhere.
fn failed(error: &keyring::Error) -> TrustError {
    let why = match error {
        keyring::Error::NoStorageAccess(_) => "it is locked or does not let this program in",
        keyring::Error::NoDefaultStore => "this system has none",
        _ => "it does not answer as expected",
    };
    TrustError::new(
        Code::SecretStore,
        format!("the secret store of the system cannot be used: {why}"),
    )
}

impl OsStore {
    /// Every secret of the product is under this name.
    pub const SERVICE: &str = BUNDLE_ID;

    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Whether this system has a store. Where it has none, the encrypted file takes its place.
    #[must_use]
    pub fn is_there() -> bool {
        keyring::Entry::store_status().is_ok()
    }

    fn entry(name: &SecretName) -> Result<keyring::Entry> {
        keyring::Entry::new(Self::SERVICE, name.as_str()).map_err(|error| failed(&error))
    }
}

impl SecretStore for OsStore {
    fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        Self::entry(name)?
            .set_secret(secret.expose())
            .map_err(|error| failed(&error))
    }

    fn delete(&self, name: &SecretName) -> Result<bool> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(error) => Err(failed(&error)),
        }
    }

    fn read(&self, name: &SecretName, _: &Inside) -> Result<Option<Secret>> {
        match Self::entry(name)?.get_secret() {
            Ok(bytes) => Secret::new(bytes).map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(failed(&error)),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    #[test]
    fn an_error_of_the_library_does_not_carry_the_secret() {
        let own = ["sk", "test", "Zx81Qv"].join("-");
        let errors = [
            keyring::Error::BadEncoding(own.clone().into_bytes()),
            keyring::Error::BadStoreFormat(own.clone()),
            keyring::Error::Invalid(own.clone(), own.clone()),
        ];
        for error in errors {
            let shown = failed(&error);
            assert_eq!(shown.code(), Code::SecretStore);
            assert!(!format!("{shown} {shown:?}").contains(&own));
        }
    }
}
