//! The password with which a request passes the proxy of a company (decision D176). The owner names a stored key in `config/network.json`, and
//! only the kernel reads that file for it.

use super::{SecretName, SecretStore, needed};
use crate::error::{Code, Result, TrustError};

/// Hands the stored password over, once. Beside the headers of the broker and the key of a collector this is the only secret that leaves the crate: it goes to the
/// program that writes it into the request for a way, and it must not be kept elsewhere or logged there.
pub fn proxy_password<T>(
    store: &dyn SecretStore,
    name: &SecretName,
    take: impl FnOnce(&str) -> T,
) -> Result<T> {
    let secret = needed(store, name)?;
    // A stored secret is always text, and an error of the reader would name a part of it.
    std::str::from_utf8(secret.expose())
        .map(take)
        .map_err(|_| TrustError::new(Code::SecretInvalid, "a secret is one line of text"))
}
