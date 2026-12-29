//! The rows behind `harness-trust` (M1.2): its approvals and its devices live in the ledger. The key of the seal comes from the
//! store of secrets when it is needed first.

use crate::change_answers;
use crate::errors::KernelError;
use crate::proposed_jobs;
use crate::secret_place::SecretPlace;
use harness_ledger::effects::NewEffect;
use harness_ledger::{Ledger, LedgerError, devices, sealed_approvals};
use harness_protocol::contracts_generated::rpc_generated::{
    Id, Principal, PrincipalKind, Sha256, UtcTime,
};
use harness_trust::approvals::{
    ApprovalKey, ApprovalStore, Approvals, CHANGE, Decider, Device, DeviceStore, Devices, Effect,
    Rows, Sealed,
};
use harness_trust::permission::Answerer;
use harness_trust::redact::Redactor;
use harness_trust::rules::RuleSet;
use harness_trust::secrets::{Secret, of_git, redactor_with};
use harness_trust::{Code, Result, TrustError};
use serde_json::Value;
use std::cell::RefCell;
use std::fmt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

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
struct InLedger(Arc<Ledger>);

impl fmt::Debug for InLedger {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("InLedger")
    }
}

fn row_of(sealed: &Sealed) -> Result<sealed_approvals::Row> {
    let bound = sealed.bound.as_ref().map(serde_json::to_value).transpose();
    Ok(sealed_approvals::Row {
        record: sealed.record.clone(),
        bound: bound.map_err(|_| TrustError::new(Code::Internal, "the approval has no text"))?,
    })
}

/// The approval in a row. Nothing when something else stands beside its record than this program writes there.
fn sealed_of(row: sealed_approvals::Row) -> Option<Sealed> {
    let bound = row.bound.map(serde_json::from_value).transpose().ok()?;
    Some(Sealed {
        record: row.record,
        bound,
    })
}

/// Who said yes in a row, a person or the automatic review. Its seal is checked when the approval is used, so a row that somebody
/// changed gains nothing from what it says here.
pub fn answerer_of(row: sealed_approvals::Row) -> Result<Answerer> {
    sealed_of(row)
        .map(|sealed| sealed.answerer())
        .ok_or_else(changed_row)
}

fn rows_of(found: sealed_approvals::Rows) -> Rows {
    let mut rows = Rows {
        records: Vec::new(),
        tampered: found.unreadable.into_iter().map(Id).collect(),
    };
    for row in found.good {
        let id = row.record.approval_id.clone();
        match sealed_of(row) {
            Some(sealed) => rows.records.push(sealed),
            None => rows.tampered.push(id),
        }
    }
    rows
}

fn changed_row() -> TrustError {
    TrustError::new(
        Code::ApprovalTampered,
        "this approval was changed outside of this program",
    )
}

impl ApprovalStore for InLedger {
    fn insert(&self, record: &Sealed) -> Result<()> {
        sealed_approvals::insert(&self.0, &row_of(record)?).map_err(kept)
    }

    fn load(&self, approval_id: &Id) -> Result<Option<Sealed>> {
        let stored =
            sealed_approvals::load(&self.0, &approval_id.0).map_err(|error| match error {
                LedgerError::Corrupt(_) => changed_row(),
                error => kept(error),
            })?;
        match stored {
            // The seal knows nothing of this end, so nobody may work with the record.
            Some(stored) if stored.is_ended => Err(TrustError::new(
                Code::ApprovalExpired,
                "this approval is over; ask again",
            )),
            Some(stored) => sealed_of(stored.row).map(Some).ok_or_else(changed_row),
            None => Ok(None),
        }
    }

    fn open(&self) -> Result<Rows> {
        sealed_approvals::open(&self.0).map(rows_of).map_err(kept)
    }

    fn of_run(&self, run_id: &Id) -> Result<Rows> {
        sealed_approvals::of_run(&self.0, &run_id.0)
            .map(rows_of)
            .map_err(kept)
    }

    fn swap(&self, from: &Sealed, to: &Sealed, effect: Option<&Effect>) -> Result<bool> {
        let (from, to) = (row_of(from)?, row_of(to)?);
        let Some(effect) = effect else {
            return sealed_approvals::swap(&self.0, &from, &to, None).map_err(kept);
        };
        if to.record.scopes.iter().any(|scope| scope.0 == CHANGE) {
            return change_answers::write(&self.0, &from, &to, effect).map_err(kept);
        }
        if proposed_jobs::is_one(&to.record) {
            return proposed_jobs::write(&self.0, &from, &to, effect).map_err(kept);
        }
        let lease_epoch = effect.value["lease_epoch"].as_i64().ok_or_else(|| {
            TrustError::new(Code::Internal, "the use of an approval names no lease")
        })?;
        let is_done = effect.value["is_done"] == true;
        let effect = NewEffect {
            kind: effect.kind.clone(),
            target: to.record.target.clone(),
            before_sha256: None,
            after_sha256: None,
            // The ledger writes the number of this approval here itself.
            approval_id: None,
        };
        let used = sealed_approvals::Use {
            lease_epoch,
            effect: &effect,
        };
        if is_done {
            return sealed_approvals::swap_done(&self.0, &from, &to, &used).map_err(kept);
        }
        sealed_approvals::swap(&self.0, &from, &to, Some(&used)).map_err(kept)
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
        owner_mark: row.owner_mark,
    }
}

impl DeviceStore for Paired {
    fn insert(&self, device: &Device) -> Result<()> {
        devices::pair_with(
            &self.0,
            &device.device_id.0,
            &device.name,
            &device.token_sha256.0,
            device.owner_mark.as_deref(),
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

    fn paired(&self, device_id: &Id) -> Result<Option<Device>> {
        match devices::get(&self.0, &device_id.0) {
            Ok(row) if row.revoked_at_utc.is_none() => Ok(Some(device_of(row))),
            Ok(_) | Err(LedgerError::NotFound(_)) => Ok(None),
            Err(error) => Err(kept(error)),
        }
    }

    fn marked(&self) -> Result<Vec<Device>> {
        devices::marked(&self.0)
            .map(|rows| rows.into_iter().map(device_of).collect())
            .map_err(kept)
    }

    fn set_mark(&self, device_id: &Id, mark: Option<&str>) -> Result<bool> {
        devices::set_owner_mark(&self.0, &device_id.0, mark).map_err(kept)
    }
}

/// The name of the owner as a principal. An app home has one owner.
pub const OWNER: &str = "owner";

fn principal(kind: PrincipalKind, id: &str) -> Principal {
    Principal {
        kind,
        id: Id(id.to_owned()),
    }
}

#[must_use]
pub fn owner() -> Principal {
    principal(PrincipalKind::Owner, OWNER)
}

/// Whoever asks a question in the name of the kernel.
#[must_use]
pub fn system() -> Principal {
    principal(PrincipalKind::System, "system")
}

/// A paired device as it answers. Its pairing is the grant.
#[must_use]
pub fn device(device_id: &str) -> Decider {
    Decider {
        principal: principal(PrincipalKind::Device, device_id),
        grant_id: Some(Id(device_id.to_owned())),
    }
}

/// What a rule file was when it was read. The system writes the last two numbers and nobody can set them back.
type Stamp = (u64, u64, u64, i64, i64);

/// Everything of `harness-trust` that lives as long as the kernel.
pub struct Trust {
    ledger: Arc<Ledger>,
    pub secrets: SecretPlace,
    pub devices: Devices,
    approvals: Mutex<Option<Arc<Approvals>>>,
    owner_rules: Mutex<Option<(Stamp, RuleSet)>>,
    acts: Mutex<()>,
}

impl Trust {
    #[must_use]
    pub fn new(ledger: Arc<Ledger>, secrets: SecretPlace) -> Self {
        Self {
            devices: Devices::new(Arc::new(Paired(Arc::clone(&ledger)))),
            ledger,
            secrets,
            approvals: Mutex::new(None),
            owner_rules: Mutex::new(None),
            acts: Mutex::new(()),
        }
    }

    /// One change of approvals, devices, secrets or switches at a time, so that an intent of the command log belongs to one act. The
    /// lock guards no data, so a panic in an act leaves nothing half-changed behind it.
    pub fn one_act(&self) -> MutexGuard<'_, ()> {
        self.acts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The rules of the product, then those of the owner in `config/rules.toml`. A file that is there and cannot be used stops every
    /// question: the owner wrote it to forbid something.
    pub fn rules(&self, home: &Path) -> Result<Vec<RuleSet>> {
        let mut rules = vec![RuleSet::built_in().clone()];
        let path = home.join("config").join("rules.toml");
        let stamp = match path.symlink_metadata() {
            Ok(meta) => (
                meta.dev(),
                meta.ino(),
                meta.len(),
                meta.ctime(),
                meta.ctime_nsec(),
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(rules),
            Err(_) => {
                return Err(TrustError::new(
                    Code::RulesInvalid,
                    "the rule file cannot be read",
                ));
            }
        };
        let mut known = self
            .owner_rules
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // Reading a file runs every example in it, which takes longer than a question may.
        let set = match known.as_ref() {
            Some((old, set)) if *old == stamp => set.clone(),
            _ => {
                let set = RuleSet::load(&path)?;
                *known = Some((stamp, set.clone()));
                set
            }
        };
        rules.push(set);
        Ok(rules)
    }

    /// Takes the stored secrets out of text that leaves a command.
    pub fn redactor(&self) -> Result<Redactor> {
        self.redactor_with(Vec::new())
    }

    /// Every secret that is stored, every key that a program of the owner has printed, every token of a server of tools, and these.
    fn redactor_with(&self, mut more: Vec<Secret>) -> Result<Redactor> {
        let names = self.secrets.stored()?;
        more.extend(self.secrets.printed()?);
        more.extend(self.secrets.tokens()?);
        if names.is_empty() {
            return Ok(Redactor::new(&more));
        }
        redactor_with(self.secrets.open()?.as_ref(), &names, more)
    }

    /// The same for a command of this project: also the tokens and passwords in the settings of its git, which the command can read.
    pub fn redactor_of(&self, root: &Path) -> Result<Redactor> {
        self.redactor_with(of_git(root))
    }

    /// True when a stored secret stands in a text of this value.
    pub fn reveals(&self, value: &Value) -> Result<bool> {
        fn texts<'a>(value: &'a Value, found: &mut Vec<&'a str>) {
            match value {
                Value::String(text) => found.push(text),
                Value::Array(items) => items.iter().for_each(|item| texts(item, found)),
                Value::Object(members) => members.iter().for_each(|(name, item)| {
                    found.push(name);
                    texts(item, found);
                }),
                _ => {}
            }
        }
        let redactor = self.redactor()?;
        let mut found = Vec::new();
        texts(value, &mut found);
        // The parts of a command are one text when they are put together.
        let whole = found.concat();
        Ok(found
            .into_iter()
            .chain([whole.as_str()])
            .any(|text| redactor.text(text) != text))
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
            Arc::new(InLedger(Arc::clone(&self.ledger))),
            Arc::new(Paired(Arc::clone(&self.ledger))),
            key,
        ));
        *place = Some(Arc::clone(&approvals));
        Ok(approvals)
    }
}
