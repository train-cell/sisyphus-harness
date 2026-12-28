//! The key of the collector to which the owner sends the steps of a run (decision D177). The owner names a stored key and its header in
//! `config/telemetry.json`, sees both names before each export, and only the kernel reads that file for it.

use super::auth_header;
use super::grant::{AuthHeader, is_header_name};
use crate::error::{Code, Result, TrustError};
use crate::secrets::{SecretName, SecretStore, needed};

impl AuthHeader {
    /// The header of this name, and `authorization: Bearer <key>` without one. A header that says where a message goes or where it ends is
    /// none for a key.
    pub fn for_collector(name: Option<&str>) -> Result<Self> {
        match name {
            None => Ok(Self::Bearer),
            Some(name) if is_header_name(name) => Ok(Self::Named(name.to_owned())),
            Some(_) => Err(TrustError::new(
                Code::InvalidInput,
                "the header of the key has another meaning, or is no plain name in small letters",
            )),
        }
    }

    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::Bearer => "authorization",
            Self::Named(name) => name,
        }
    }
}

/// Hands over the header with the stored key, once. It goes to the program that writes it into the connection, and it must not be kept
/// elsewhere or logged there.
pub fn collector_key<T>(
    store: &dyn SecretStore,
    name: &SecretName,
    auth: &AuthHeader,
    take: impl FnOnce(&str, &[u8]) -> T,
) -> Result<T> {
    let secret = needed(store, name)?;
    let (header, value) = auth_header(auth, &secret)?;
    Ok(take(header, &value))
}
