//! Tokens of the callers (decision 0002, "Socket protocol"). The owner and the system tokens are random
//! and new at every start; they are written to `run/owner.token` and `run/system.token` with mode 0600.
//! A presented token is compared in constant time, and its length is not secret.

use crate::session::Principal;
use harness_store::fsx;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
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
    /// Makes new tokens and writes both files. A file from an earlier start is replaced, and one that a crash left
    /// half written is removed.
    pub fn create(run_dir: &Path) -> io::Result<Self> {
        fsx::sweep_temps(run_dir).map_err(|error| io::Error::other(error.message().to_owned()))?;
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

/// The claims of a run token: the run it is for, the project of the run, the lease epoch it was made for, and
/// the time after which it is refused. Nothing in it is secret; the MAC makes it unforgeable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunClaims {
    pub run_id: String,
    pub project_id: String,
    pub lease_epoch: i64,
    /// Unix seconds, UTC.
    pub expires_at: i64,
}

/// Why a run token is refused. The message that a caller sees is the same for every reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenError {
    Malformed,
    BadMac,
    Expired,
}

/// The secret of run tokens. It is made at each start and lives only in memory, so a restart makes every
/// run token useless. Debug output never shows it.
pub struct RunSecret {
    key: [u8; 32],
}

impl fmt::Debug for RunSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RunSecret(<redacted>)")
    }
}

/// The longest run token that is read. A longer one is malformed without any further work.
const MAX_TOKEN: usize = 4096;
const PREFIX: &str = "v1";

impl RunSecret {
    pub fn new() -> Self {
        Self {
            key: rand::random(),
        }
    }

    /// The token of some claims: `v1.<payload in hex>.<HMAC-SHA-256 in hex>`.
    pub fn mint(&self, claims: &RunClaims) -> String {
        let payload = serde_json::to_vec(claims).unwrap_or_default();
        let body = format!("{PREFIX}.{}", hex_of(&payload));
        let mac = self.mac_of(body.as_bytes());
        format!("{body}.{}", hex_of(&mac))
    }

    /// The claims of a token that this secret made and that has not expired at `now` (unix seconds).
    pub fn verify(&self, token: &str, now: i64) -> Result<RunClaims, TokenError> {
        if token.len() > MAX_TOKEN {
            return Err(TokenError::Malformed);
        }
        let mut parts = token.split('.');
        let (Some(prefix), Some(payload), Some(mac), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(TokenError::Malformed);
        };
        if prefix != PREFIX {
            return Err(TokenError::Malformed);
        }
        let body = format!("{prefix}.{payload}");
        let presented = unhex(mac).ok_or(TokenError::Malformed)?;
        let expected = self.mac_of(body.as_bytes());
        if !bool::from(presented.as_slice().ct_eq(expected.as_slice())) {
            return Err(TokenError::BadMac);
        }
        let bytes = unhex(payload).ok_or(TokenError::Malformed)?;
        let claims: RunClaims =
            serde_json::from_slice(&bytes).map_err(|_| TokenError::Malformed)?;
        if now >= claims.expires_at {
            return Err(TokenError::Expired);
        }
        Ok(claims)
    }

    fn mac_of(&self, message: &[u8]) -> Vec<u8> {
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(&self.key)
            .unwrap_or_else(|_| unreachable_key());
        mac.update(message);
        mac.finalize().into_bytes().to_vec()
    }
}

impl Default for RunSecret {
    fn default() -> Self {
        Self::new()
    }
}

fn unreachable_key() -> ! {
    // HMAC accepts a key of any length, so this is never reached; the function keeps the code free of unwrap.
    panic!("HMAC-SHA-256 accepts every key length")
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.is_empty()
        || !text.len().is_multiple_of(2)
        || !text.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_that_a_crash_left_half_written_is_removed_at_the_next_start() {
        let run = tempfile::tempdir().unwrap();
        let left = run.path().join(".tmp-replace-left-over");
        std::fs::write(&left, "a token").unwrap();
        Tokens::create(run.path()).unwrap();
        assert!(!left.exists());
        assert!(run.path().join(OWNER_FILE).exists());
    }

    #[test]
    fn debug_output_never_shows_a_token_or_the_secret() {
        let dir = std::env::temp_dir().join(format!("tokens-debug-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        let tokens = Tokens::create(&dir).expect("tokens are made");
        let shown = format!("{tokens:?}");
        assert!(
            !shown.contains(&tokens.owner) && !shown.contains(&tokens.system),
            "{shown}"
        );
        let secret = RunSecret::new();
        assert!(format!("{secret:?}").contains("redacted"));
        if let Err(error) = std::fs::remove_dir_all(&dir) {
            eprintln!("the scratch folder was not removed: {error}");
        }
    }

    #[test]
    fn a_run_token_is_refused_when_it_is_changed_or_expired() {
        let secret = RunSecret::new();
        let claims = RunClaims {
            run_id: "run-1".to_owned(),
            project_id: "proj-alpha".to_owned(),
            lease_epoch: 0,
            expires_at: 1000,
        };
        let token = secret.mint(&claims);
        assert_eq!(secret.verify(&token, 999), Ok(claims.clone()));
        assert_eq!(secret.verify(&token, 1000), Err(TokenError::Expired));
        let changed = token.replacen("v1.", "v1.00", 1);
        assert!(secret.verify(&changed, 0).is_err());
        let forged = format!("v1.{}.{}", hex_of(b"{}"), "00".repeat(32));
        assert_eq!(secret.verify(&forged, 0), Err(TokenError::BadMac));
        assert_eq!(secret.verify("v2.x.y", 0), Err(TokenError::Malformed));
        assert_eq!(
            secret.verify(&"v1.".repeat(2000), 0),
            Err(TokenError::Malformed)
        );
        let other = RunSecret::new();
        assert_eq!(
            other.verify(&token, 0),
            Err(TokenError::BadMac),
            "another start's secret refuses it"
        );
    }
}
