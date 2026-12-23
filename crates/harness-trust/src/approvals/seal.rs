//! The seal over a record and the short code for people.

use crate::error::{Code, Result, TrustError};
use crate::secrets::{Secret, SecretName, SecretStatus, SecretStore};
use harness_protocol::canonical_json;
use harness_protocol::contracts_generated::eval_generated::{ApprovalRecord, Mac};
use hmac::{Hmac, KeyInit, Mac as _};
use serde_json::Value;
use sha2::Sha256;
use std::fmt;
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

/// Both texts name their version. Another form of the record gets another name, and old seals end with it.
const RECORD: &str = "harness-approval-v1\n";
const SHORT_CODE: &str = "harness-approval-code-v1\n";
/// The name of the key in the store of secrets.
const NAME: &str = "approval-key";
/// The key of the seal. It lives in the store of secrets and nowhere else.
pub struct ApprovalKey(Zeroizing<[u8; 32]>);

impl fmt::Debug for ApprovalKey {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("***")
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .flat_map(|byte| [byte >> 4, byte & 15])
        .map(|half| char::from(b"0123456789abcdef"[usize::from(half)]))
        .collect()
}

fn from_hex(text: &[u8]) -> Option<[u8; 32]> {
    let digit = |byte: u8| {
        char::from(byte)
            .to_digit(16)
            .and_then(|digit| u8::try_from(digit).ok())
    };
    let mut found = [0; 32];
    let (pairs, rest) = text.as_chunks::<2>();
    if pairs.len() != found.len() || !rest.is_empty() {
        return None;
    }
    for (byte, [high, low]) in found.iter_mut().zip(pairs) {
        *byte = digit(*high)? << 4 | digit(*low)?;
    }
    Some(found)
}

impl ApprovalKey {
    /// The key of this installation. The first call makes it. Whoever deletes it ends every open approval.
    pub fn of(store: &dyn SecretStore) -> Result<Self> {
        let name = SecretName::new(NAME)?;
        if store.status(&name)? == SecretStatus::Missing {
            let fresh = Zeroizing::new(rand::random::<[u8; 32]>());
            store.set(&name, Secret::new(hex(fresh.as_ref()).into_bytes())?)?;
        }
        // Read again also after a write, so that a store that keeps nothing is noticed here. Only the one kernel of an
        // installation may call this: of two first calls at the same moment one can keep a key that the other replaced. Its
        // approvals are then refused after the next start, and none is accepted that should not be.
        let stored = crate::secrets::needed(store, &name)?;
        let key = from_hex(stored.expose()).ok_or_else(|| {
            TrustError::new(
                Code::SecretInvalid,
                "the stored key for approvals is no key",
            )
        })?;
        Ok(Self(Zeroizing::new(key)))
    }

    /// Over everything in the record but the seal itself.
    fn mac(&self, purpose: &str, record: &ApprovalRecord) -> Result<Hmac<Sha256>> {
        let failed = || TrustError::new(Code::Internal, "the approval cannot be sealed");
        let mut value = serde_json::to_value(record).map_err(|_| failed())?;
        if let Value::Object(members) = &mut value {
            members.remove("receipt_mac");
        }
        let mut mac = Hmac::<Sha256>::new_from_slice(self.0.as_ref()).map_err(|_| failed())?;
        mac.update(purpose.as_bytes());
        mac.update(canonical_json(&value).as_bytes());
        Ok(mac)
    }

    pub(super) fn seal(&self, record: &mut ApprovalRecord) -> Result<()> {
        let mac = self.mac(RECORD, record)?;
        record.receipt_mac = Mac(hex(&mac.finalize().into_bytes()));
        Ok(())
    }

    pub(super) fn check(&self, record: &ApprovalRecord) -> Result<()> {
        let mac = self.mac(RECORD, record)?;
        let is_right = from_hex(record.receipt_mac.0.as_bytes())
            .is_some_and(|seal| mac.verify_slice(&seal).is_ok());
        if is_right {
            Ok(())
        } else {
            let why = format!(
                "the approval {} was changed outside of this program",
                record.approval_id.0
            );
            Err(TrustError::new(Code::ApprovalTampered, why))
        }
    }

    /// Eight characters from everything that an open question says, so another action has another code.
    pub(super) fn short_code(&self, record: &ApprovalRecord) -> Result<String> {
        let mac = self.mac(SHORT_CODE, record)?;
        let text = hex(&mac.finalize().into_bytes()[..4]).to_uppercase();
        Ok(format!("{}-{}", &text[..4], &text[4..]))
    }
}

/// Reads a code as people type it: in small letters, with spaces, and with letters of another alphabet that look the same.
/// The answer is nothing for a text that can be no code.
pub(super) fn read_code(typed: &str) -> Option<String> {
    let letters = typed
        .chars()
        .filter(|letter| !letter.is_whitespace() && !matches!(letter, '-' | '–' | '—' | '_'));
    let read = |letter: char| match letter {
        'Α' | 'α' | 'А' | 'а' => 'A',
        'Β' | 'β' | 'В' | 'в' => 'B',
        'С' | 'с' => 'C',
        'Ε' | 'ε' | 'Е' | 'е' => 'E',
        'O' | 'o' | 'Ο' | 'ο' | 'О' | 'о' => '0',
        'I' | 'i' | 'l' | 'L' | 'Ι' | 'ι' => '1',
        other => other.to_ascii_uppercase(),
    };
    let found: String = letters.take(9).map(read).collect();
    let is_code = found.len() == 8 && found.bytes().all(|byte| byte.is_ascii_hexdigit());
    is_code.then(|| format!("{}-{}", &found[..4], &found[4..]))
}

/// Compares two codes in the same time, wherever they differ.
pub(super) fn is_same(code: &str, typed: Option<&str>) -> bool {
    typed.is_some_and(|typed| code.as_bytes().ct_eq(typed.as_bytes()).into())
}

#[cfg(test)]
mod tests {
    use super::read_code;

    #[test]
    fn a_code_is_read_as_people_type_it() {
        // Greek and Cyrillic letters that look like the ones on the screen, and the two digits that look like letters.
        for typed in [
            "A9F3-C21B",
            "a9f3c21b",
            " A9F3 C21B ",
            "Α9F3–С2IΒ",
            "а9f3_с21в",
        ] {
            assert_eq!(read_code(typed).as_deref(), Some("A9F3-C21B"), "{typed}");
        }
        for (typed, code) in [("ΕΟοО-еεoO", "E000-EE00"), ("ΙιlL-αВβb", "1111-ABBB")] {
            assert_eq!(read_code(typed).as_deref(), Some(code), "{typed}");
        }
        for typed in [
            "",
            "A9F3-C21",
            "A9F3-C21B0",
            "A9F3-C21G",
            "Ω9F3-C21B",
            "A9F3-C21B-A9F3-C21B",
        ] {
            assert_eq!(read_code(typed), None, "{typed}");
        }
    }
}
