//! Tokens of the callers (decision 0002, "Socket protocol"). The owner and the system tokens are random
//! and new at every start; they are written to `run/owner.token` and `run/system.token` with mode 0600.
//! A presented token is compared in constant time, and its length is not secret.

use crate::session::Principal;
use harness_store::fsx;
use std::fmt;
use std::io;
use std::path::Path;
use subtle::ConstantTimeEq;

/// The owner token file name in the run folder.
pub const OWNER_FILE: &str = "owner.token";
/// The system token file name in the run folder.
pub const SYSTEM_FILE: &str = "system.token";

/// The two tokens of this start. Debug output never shows them.
pub struct Tokens {
    owner: String,
    system: String,
}

impl fmt::Debug for Tokens {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Tokens { owner: <redacted>, system: <redacted> }")
    }
}

impl Tokens {
    /// Makes new tokens and writes both files. A file from an earlier start is replaced.
    pub fn create(run_dir: &Path) -> io::Result<Self> {
        let tokens = Self {
            owner: random_token(),
            system: random_token(),
        };
        write_token(&run_dir.join(OWNER_FILE), &tokens.owner)?;
        write_token(&run_dir.join(SYSTEM_FILE), &tokens.system)?;
        Ok(tokens)
    }

    /// The principal of a presented token, or `None` when no token of this start matches.
    pub fn resolve(&self, presented: &str) -> Option<Principal> {
        if matches_token(presented, &self.owner) {
            Some(Principal::Owner)
        } else if matches_token(presented, &self.system) {
            Some(Principal::System)
        } else {
            None
        }
    }
}

fn random_token() -> String {
    let bytes: [u8; 32] = rand::random();
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Equal length and equal bytes, compared without an early exit on the first difference.
pub fn matches_token(presented: &str, expected: &str) -> bool {
    let left = presented.as_bytes();
    let right = expected.as_bytes();
    left.len() == right.len() && bool::from(left.ct_eq(right))
}

fn write_token(path: &Path, token: &str) -> io::Result<()> {
    fsx::atomic_write(path, token.as_bytes(), fsx::PRIVATE_FILE)
        .map_err(|error| io::Error::other(error.message().to_owned()))
}
