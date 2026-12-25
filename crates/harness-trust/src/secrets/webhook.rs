//! Whether a webhook is from somebody who has its secret (plan H9, "Standard Webhooks HMAC-SHA256"). The sender signs the ID, the time
//! and the exact body, joined by dots. The key never leaves this crate: whoever asks brings the signatures and gets yes or no.

use super::{Secret, SecretName, SecretStore, needed};
use crate::error::{Code, Result, TrustError};
use base64::Engine as _;
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use hmac::{Hmac, KeyInit, Mac as _};
use sha2::Sha256;
use subtle::{Choice, ConstantTimeEq as _};
use zeroize::Zeroizing;

/// Before each key, as senders show it to a person.
const PREFIX: &str = "whsec_";
/// The standard asks for keys of this many bytes.
const KEY_BYTES: std::ops::RangeInclusive<usize> = 24..=64;
/// So many keys can be in one secret. While a key is changed there are two.
const MOST_KEYS: usize = 4;
/// So many signatures are looked at. A sender writes one for each of its keys.
const MOST_SIGNATURES: usize = 16;
const LONGEST_ID: usize = 200;
/// Enough for the year 33658, and short enough that no arithmetic on it can overflow.
const LONGEST_TIME: usize = 12;
/// Some senders leave the signs at the end of base64 out.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// What came with a webhook, exactly as it came.
#[derive(Debug, Clone, Copy)]
pub struct SignedWebhook<'a> {
    pub id: &'a str,
    /// Seconds since 1970, in the digits of the sender. Whether they are near now is for the caller to say.
    pub timestamp: &'a str,
    pub body: &'a [u8],
    /// `v1,<base64>` for each key, with a space between them. Versions that nobody here knows are left out.
    pub signatures: &'a str,
}

/// Is one of the signatures made with one of the keys of this secret? A secret has one key, or a few with a space between them while a key
/// is changed. The work is the same whichever key or signature fits, so the time says nothing about them.
pub fn verify_webhook(
    store: &dyn SecretStore,
    name: &SecretName,
    webhook: &SignedWebhook<'_>,
) -> Result<bool> {
    let secret = needed(store, name)?;
    let keys = keys_of(&secret, name)?;
    if !is_unambiguous(webhook) {
        return Ok(false);
    }
    let given: Vec<[u8; 32]> = webhook
        .signatures
        .split(' ')
        .filter_map(|one| one.strip_prefix("v1,"))
        .take(MOST_SIGNATURES)
        .filter_map(|text| BASE64.decode(text).ok()?.try_into().ok())
        .collect();
    let mut fits = Choice::from(0);
    for key in &keys {
        let mut mac = Hmac::<Sha256>::new_from_slice(key)
            .map_err(|_| TrustError::new(Code::Internal, "the key cannot be used"))?;
        mac.update(webhook.id.as_bytes());
        mac.update(b".");
        mac.update(webhook.timestamp.as_bytes());
        mac.update(b".");
        mac.update(webhook.body);
        let right = mac.finalize().into_bytes();
        for one in &given {
            fits |= right.as_slice().ct_eq(one);
        }
    }
    Ok(fits.into())
}

/// Nothing but the dots says where the ID ends and the body begins. With a dot in the ID or in the time, the same signature would fit
/// another ID and another body.
fn is_unambiguous(webhook: &SignedWebhook<'_>) -> bool {
    let SignedWebhook { id, timestamp, .. } = webhook;
    (1..=LONGEST_ID).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'.')
        && (1..=LONGEST_TIME).contains(&timestamp.len())
        && timestamp.bytes().all(|byte| byte.is_ascii_digit())
}

fn keys_of(secret: &Secret, name: &SecretName) -> Result<Vec<Zeroizing<Vec<u8>>>> {
    let unfit = || {
        TrustError::new(
            Code::SecretInvalid,
            format!(
                "the secret {} is no key for webhooks. It is {PREFIX} and base64 of 24 to 64 bytes, or up to {MOST_KEYS} of these with a space between them",
                name.as_str()
            ),
        )
    };
    let text = std::str::from_utf8(secret.expose()).map_err(|_| unfit())?;
    let keys: Vec<Zeroizing<Vec<u8>>> = text
        .split(' ')
        .map(|one| {
            let bytes = one
                .strip_prefix(PREFIX)
                .and_then(|text| BASE64.decode(text).ok())
                .map(Zeroizing::new);
            bytes.filter(|bytes| KEY_BYTES.contains(&bytes.len()))
        })
        .collect::<Option<_>>()
        .ok_or_else(unfit)?;
    if keys.len() > MOST_KEYS {
        return Err(unfit());
    }
    Ok(keys)
}
