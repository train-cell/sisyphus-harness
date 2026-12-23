//! The rows behind `harness-trust` (M1.2): its approvals and its devices live in the ledger. The key of the seal comes from the
//! store of secrets when it is needed first.

use crate::errors::KernelError;
use crate::secret_place::SecretPlace;
use harness_ledger::effects::NewEffect;
use harness_ledger::{Ledger, LedgerError, devices, sealed_approvals};
use harness_protocol::contracts_generated::eval_generated::ApprovalRecord;
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256, UtcTime};
use harness_trust::approvals::{
    ApprovalKey, ApprovalStore, Approvals, Device, DeviceStore, Devices, Effect,
};
use harness_trust::{Code, Result, TrustError};
use std::cell::RefCell;
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};

thread_local! {
    /// The refusal of the ledger behind the last error of a store. `harness-trust` has its own codes and no place for it, and
    /// the caller needs to know a lost lease from a full disk. Every call stays on its thread.
    static BEHIND: RefCell<Option<LedgerError>> = const { RefCell::new(None) };
}

fn kept(error: LedgerError) -> TrustError {
    let code = match &error {
        LedgerError::CommandConflict => Code::CommandConflict,
        LedgerError::NotFound(_) => Code::NotFound,
        _ => Code::Internal,
    };
    let message = error.to_string();
    BEHIND.set(Some(error));
    TrustError::new(code, message)
}

/// Runs work of `harness-trust` over the ledger, and gives back what the ledger said when that was the reason.
pub fn call<T>(work: impl FnOnce() -> Result<T>) -> std::result::Result<T, KernelError> {
    BEHIND.set(None);
    work().map_err(|error| match (error.code(), BEHIND.take()) {
        (Code::Internal, Some(behind)) => behind.into(),
        _ => error.into(),
    })
}

/// Approvals in the ledger.
struct Rows(Arc<Ledger>);

impl fmt::Debug for Rows {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Rows")
    }
}

impl ApprovalStore for Rows {
    fn insert(&self, record: &ApprovalRecord) -> Result<()> {
        sealed_approvals::insert(&self.0, record).map_err(kept)
    }

    fn load(&self, approval_id: &Id) -> Result<Option<ApprovalRecord>> {
        let stored = sealed_approvals::load(&self.0, &approval_id.0).map_err(kept)?;
        match stored {
            // The seal knows nothing of this end, so nobody may work with the record.
            Some(stored) if stored.is_ended => Err(TrustError::new(
                Code::ApprovalExpired,
                "this approval is over; ask again",
            )),
            stored => Ok(stored.map(|stored| stored.record)),
        }
    }

    fn open(&self) -> Result<Vec<ApprovalRecord>> {
        sealed_approvals::open(&self.0).map_err(kept)
    }

    fn swap(
        &self,
        from: &ApprovalRecord,
        to: &ApprovalRecord,
        effect: Option<&Effect>,
    ) -> Result<bool> {
        let Some(effect) = effect else {
            return sealed_approvals::swap(&self.0, from, to, None).map_err(kept);
        };
        let lease_epoch = effect.value["lease_epoch"].as_i64().ok_or_else(|| {
            TrustError::new(Code::Internal, "the use of an approval names no lease")
        })?;
        let effect = NewEffect {
            kind: effect.kind.clone(),
            target: to.target.clone(),
            before_sha256: None,
            after_sha256: None,
            // The ledger writes the number of this approval here itself.
            approval_id: None,
        };
        let used = sealed_approvals::Use {
            lease_epoch,
            effect: &effect,
        };
        sealed_approvals::swap(&self.0, from, to, Some(&used)).map_err(kept)
    }

    fn take_try(&self, principal: &Id, now_ms: i64, window_ms: i64, limit: u32) -> Result<bool> {
        sealed_approvals::take_try(&self.0, &principal.0, now_ms, window_ms, limit).map_err(kept)
    }

    fn clear_tries(&self, principal: &Id) -> Result<()> {
        sealed_approvals::clear_tries(&self.0, &principal.0).map_err(kept)
    }
}

/// Paired devices in the ledger.
struct Paired(Arc<Ledger>);

impl fmt::Debug for Paired {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Paired")
    }
}

fn device_of(row: devices::DeviceRecord) -> Device {
    Device {
        device_id: Id(row.device_id),
        name: row.device_name,
        token_sha256: Sha256(row.token_sha256),
        paired_at: UtcTime(row.paired_at_utc),
    }
}

impl DeviceStore for Paired {
    fn insert(&self, device: &Device) -> Result<()> {
        devices::pair(
            &self.0,
            &device.device_id.0,
            &device.name,
            &device.token_sha256.0,
        )
        .map(|_| ())
        .map_err(kept)
    }

    fn by_token(&self, token_sha256: &Sha256) -> Result<Option<Device>> {
        devices::by_hash(&self.0, &token_sha256.0)
            .map(|found| found.map(device_of))
            .map_err(kept)
    }

    fn revoke(&self, device_id: &Id, _: i64) -> Result<bool> {
        match devices::revoke(&self.0, &device_id.0) {
            Ok(_) => Ok(true),
            // It is not here, or it was removed before.
            Err(LedgerError::NotFound(_) | LedgerError::InvalidTransition { .. }) => Ok(false),
            Err(error) => Err(kept(error)),
        }
    }
}

/// Everything of `harness-trust` that lives as long as the kernel.
pub struct Trust {
    ledger: Arc<Ledger>,
    pub secrets: SecretPlace,
    pub devices: Devices,
    approvals: Mutex<Option<Arc<Approvals>>>,
    /// One change of approvals, devices or secrets at a time, so that an intent of the command log belongs to one act.
    pub acts: Mutex<()>,
}

impl Trust {
    #[must_use]
    pub fn new(ledger: Arc<Ledger>, secrets: SecretPlace) -> Self {
        Self {
            devices: Devices::new(Arc::new(Paired(Arc::clone(&ledger)))),
            ledger,
            secrets,
            approvals: Mutex::new(None),
            acts: Mutex::new(()),
        }
    }

    /// The approvals of this installation. The first call reads the key of the seal or makes it.
    pub fn approvals(&self) -> Result<Arc<Approvals>> {
        let mut place = self
            .approvals
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(approvals) = place.as_ref() {
            return Ok(Arc::clone(approvals));
        }
        let key = ApprovalKey::of(self.secrets.open()?.as_ref())?;
        let approvals = Arc::new(Approvals::new(
            Arc::new(Rows(Arc::clone(&self.ledger))),
            key,
        ));
        *place = Some(Arc::clone(&approvals));
        Ok(approvals)
    }
}
