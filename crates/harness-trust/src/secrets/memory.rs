//! Secrets in memory, for tests. Only a debug build has this file, so no release can be told to keep a secret there.

use super::{Inside, Secret, SecretName, SecretStore};
use crate::error::Result;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Mutex, PoisonError};

/// Keeps secrets for the life of the program.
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
            // A release has no way to copy a secret, so the copy is made here. It is cleared by itself.
            .map(|secret| Secret(secret.0.clone())))
    }
}
