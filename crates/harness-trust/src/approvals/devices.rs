//! Paired devices (`trust.device_pair`, `trust.device_verify`, `trust.device_revoke`). A device gets its token once. Only the
//! hash of it is kept, so nobody can read a token out of the store.

use super::{Approvals, Decider, utc};
use crate::error::{Code, Result, TrustError};
use harness_protocol::contracts_generated::rpc_generated::{
    Id, Principal, PrincipalKind, Sha256, UtcTime,
};
use sha2::Digest;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

/// An invitation is on the screen for a moment, as a QR code.
const INVITATION_MS: i64 = 5 * 60 * 1000;
/// So many wrong invitations end the right one too.
const WRONG_INVITATIONS: u32 = 5;
const LONGEST_NAME: usize = 100;

/// A paired device. Its number is also the grant that an approval names.
#[derive(Debug, Clone, PartialEq)]
pub struct Device {
    pub device_id: Id,
    pub name: String,
    pub token_sha256: Sha256,
    pub paired_at: UtcTime,
}

impl Device {
    /// This device as somebody who answers.
    #[must_use]
    pub fn decider(&self) -> Decider {
        Decider {
            principal: Principal {
                kind: PrincipalKind::Device,
                id: self.device_id.clone(),
            },
            grant_id: Some(self.device_id.clone()),
        }
    }
}

/// A place for devices. The ledger has one with these three operations.
pub trait DeviceStore: Send + Sync + fmt::Debug {
    /// `ERR_COMMAND_CONFLICT` when the number or the hash is taken, also by a device that was removed.
    fn insert(&self, device: &Device) -> Result<()>;
    /// The device with this hash, unless it was removed.
    fn by_token(&self, token_sha256: &Sha256) -> Result<Option<Device>>;
    /// Removes a device for good. False when there is none, or no longer.
    fn revoke(&self, device_id: &Id, now_ms: i64) -> Result<bool>;
}

/// A new secret on its way to the device that it is for. It is neither kept nor printed.
pub struct DeviceToken(Zeroizing<String>);

impl DeviceToken {
    fn new() -> Self {
        let random: [u128; 2] = rand::random();
        Self(Zeroizing::new(format!(
            "{:032x}{:032x}",
            random[0], random[1]
        )))
    }

    /// The text, for the one answer or the one picture that brings it to the device. It must not be logged.
    #[must_use]
    pub fn show_once(self) -> Zeroizing<String> {
        self.0
    }
}

impl fmt::Debug for DeviceToken {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("***")
    }
}

/// Lets one device in, once, within five minutes.
#[derive(Debug)]
pub struct Invitation {
    pub code: DeviceToken,
    pub expires_at: UtcTime,
}

struct Open {
    code_sha256: [u8; 32],
    ends_ms: i64,
    wrong: u32,
}

/// Pairs devices, knows them again, and removes them.
pub struct Devices {
    store: Arc<dyn DeviceStore>,
    /// At most one, and only in memory: after a restart the person asks for a new one.
    invitation: Mutex<Option<Open>>,
}

impl fmt::Debug for Devices {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("Devices")
    }
}

fn hash(text: &str) -> [u8; 32] {
    sha2::Sha256::digest(text.as_bytes()).into()
}

fn hash_text(text: &str) -> Sha256 {
    Sha256(
        hash(text)
            .iter()
            .flat_map(|byte| [byte >> 4, byte & 15])
            .filter_map(|half| char::from_digit(half.into(), 16))
            .collect(),
    )
}

fn unknown() -> TrustError {
    // Whether it was never here, was removed or is misspelled is nobody's business.
    TrustError::new(Code::NotFound, "this device or invitation is not known")
}

impl Devices {
    #[must_use]
    pub fn new(store: Arc<dyn DeviceStore>) -> Self {
        Self {
            store,
            invitation: Mutex::new(None),
        }
    }

    /// Makes an invitation. The caller must be a person in a local session. An older invitation ends with it.
    pub fn invite(&self, now_ms: i64) -> Result<Invitation> {
        let code = DeviceToken::new();
        let ends_ms = now_ms.saturating_add(INVITATION_MS);
        let expires_at = utc(ends_ms)?;
        let open = Open {
            code_sha256: hash(&code.0),
            ends_ms,
            wrong: 0,
        };
        *self
            .invitation
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(open);
        Ok(Invitation { code, expires_at })
    }

    /// Lets a device in that shows the invitation, and gives it its token.
    pub fn pair(&self, invitation: &str, name: &str, now_ms: i64) -> Result<(Device, DeviceToken)> {
        let is_name = !name.trim().is_empty()
            && name.chars().count() <= LONGEST_NAME
            && !name.chars().any(char::is_control);
        if !is_name {
            return Err(TrustError::new(
                Code::InvalidInput,
                "a device needs a name of one line",
            ));
        }
        self.accept(invitation, now_ms)?;
        let token = DeviceToken::new();
        let device = Device {
            device_id: Id(format!("dev_{:032x}", rand::random::<u128>())),
            name: name.trim().to_owned(),
            token_sha256: hash_text(&token.0),
            paired_at: utc(now_ms)?,
        };
        self.store.insert(&device)?;
        Ok((device, token))
    }

    /// Takes the invitation away when it is the right one, so that no second device can use it.
    fn accept(&self, invitation: &str, now_ms: i64) -> Result<()> {
        let mut place = self
            .invitation
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let Some(open) = place.as_mut() else {
            return Err(unknown());
        };
        if now_ms >= open.ends_ms {
            *place = None;
            return Err(unknown());
        }
        if open.code_sha256.ct_eq(&hash(invitation)).into() {
            *place = None;
            return Ok(());
        }
        open.wrong += 1;
        if open.wrong >= WRONG_INVITATIONS {
            *place = None;
        }
        Err(unknown())
    }

    /// Knows a device by its token.
    pub fn verify(&self, token: &str) -> Result<Device> {
        self.store.by_token(&hash_text(token))?.ok_or_else(unknown)
    }

    /// Removes a device and takes back what it may still decide or has decided. The answer says how many approvals ended.
    pub fn revoke(&self, device_id: &Id, approvals: &Approvals, now_ms: i64) -> Result<usize> {
        let was_there = self.store.revoke(device_id, now_ms)?;
        // Also for a device that was removed before: the last time may have stopped halfway.
        let ended = approvals.drop_grant(device_id)?;
        if was_there || ended > 0 {
            Ok(ended)
        } else {
            Err(unknown())
        }
    }
}

/// Keeps devices for the life of the program, for tests.
#[derive(Debug, Default)]
pub struct MemoryDevices(Mutex<BTreeMap<String, (Device, bool)>>);

impl DeviceStore for MemoryDevices {
    fn insert(&self, device: &Device) -> Result<()> {
        let mut rows = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if rows.values().any(|(old, _)| {
            old.device_id == device.device_id || old.token_sha256 == device.token_sha256
        }) {
            return Err(TrustError::new(
                Code::CommandConflict,
                "this device is there already",
            ));
        }
        rows.insert(device.device_id.0.clone(), (device.clone(), true));
        Ok(())
    }

    fn by_token(&self, token_sha256: &Sha256) -> Result<Option<Device>> {
        let rows = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(rows
            .values()
            .find(|(device, is_paired)| *is_paired && device.token_sha256 == *token_sha256)
            .map(|(device, _)| device.clone()))
    }

    fn revoke(&self, device_id: &Id, _: i64) -> Result<bool> {
        let mut rows = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(rows
            .get_mut(&device_id.0)
            .is_some_and(|(_, is_paired)| std::mem::replace(is_paired, false)))
    }
}
