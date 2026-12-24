//! What a computer can do, as it was measured (plan Appendix J1, decision D21). The ledger keeps the newest profile and a
//! bounded number of the ones before it, so that a person sees what a new system changed.
//!
//! This module checks what a profile says about itself. Whether it belongs to this computer, and how much of its limits
//! counts, the kernel decides, because the ledger does not know the computer.

use crate::clock::{utc_input, utc_millis};
use crate::codec::{check_contract, digest, from_stored, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::ability_generated::HardwareProfile;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

/// How many profiles stay, the newest among them.
pub const KEPT: u32 = 20;

/// How far the time of a measurement may lie ahead. The program that measures and the kernel read the same clock, so more
/// than this is a wrong time, and a wrong time would make an old measurement look new for ever.
const AHEAD_MS: i64 = 5 * 60 * 1000;

/// What `ability.record_hardware` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recorded {
    /// SHA-256 of the canonical text of the profile.
    pub profile_sha256: String,
    pub recorded_at: String,
    /// Profiles that are kept now, this one among them.
    pub kept: u32,
}

/// The newest profile, as it was given.
#[derive(Debug, Clone, PartialEq)]
pub struct Newest {
    pub profile: Value,
    /// The time of the measurement in the form that the ledger stores.
    pub measured_utc: String,
    pub recorded_at: String,
}

impl Newest {
    /// Seconds since the measurement; 0 for one that lies a little ahead. `None` when it lies further ahead: the clock was wrong then, or it
    /// is wrong now.
    #[must_use]
    pub fn age_seconds(&self, now_ms: i64) -> Option<i64> {
        let measured = utc_millis(&self.measured_utc)?;
        (measured <= now_ms + AHEAD_MS).then(|| ((now_ms - measured) / 1000).max(0))
    }

    /// The profile as its contract type.
    pub fn typed(&self) -> Result<HardwareProfile> {
        from_stored(&self.profile.to_string())
    }
}

/// Keeps a profile as the newest one.
pub fn record(ledger: &Ledger, profile: &Value) -> Result<Recorded> {
    ledger.write(|tx| record_in(ledger, tx, profile))
}

/// The change of `record`, in a transaction that the caller holds.
pub fn record_in(ledger: &Ledger, tx: &Transaction<'_>, profile: &Value) -> Result<Recorded> {
    let measured_utc = check(profile, ledger.now_ms())?;
    let recorded_at = ledger.now();
    tx.execute(
        "INSERT INTO hardware_profiles (profile_json, measured_utc, recorded_at) VALUES (?1, ?2, ?3)",
        params![profile.to_string(), measured_utc, recorded_at],
    )?;
    tx.execute(
        "DELETE FROM hardware_profiles WHERE profile_number NOT IN
             (SELECT profile_number FROM hardware_profiles ORDER BY profile_number DESC LIMIT ?1)",
        [KEPT],
    )?;
    let kept = tx.query_row("SELECT count(*) FROM hardware_profiles", [], |row| {
        row.get(0)
    })?;
    Ok(Recorded {
        profile_sha256: digest(profile),
        recorded_at,
        kept,
    })
}

/// The newest profile, or `None` when nobody has measured. A row that does not read is an error: it must not look like a
/// computer that was never measured.
pub fn newest(ledger: &Ledger) -> Result<Option<Newest>> {
    let row: Option<(String, String, String)> = ledger.read(|connection| {
        connection
            .query_row(
                "SELECT profile_json, measured_utc, recorded_at FROM hardware_profiles
                 ORDER BY profile_number DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(unreadable)
    })?;
    let Some((text, measured_utc, recorded_at)) = row else {
        return Ok(None);
    };
    let profile = parse_stored(&text)?;
    check_contract("HardwareProfile", &profile).map_err(|error| {
        LedgerError::Corrupt(format!("the stored measurement does not fit: {error}"))
    })?;
    if utc_millis(&measured_utc).is_none() {
        return Err(LedgerError::Corrupt(
            "the stored time of the measurement is no time".into(),
        ));
    }
    Ok(Some(Newest {
        profile,
        measured_utc,
        recorded_at,
    }))
}

/// One wrong bit makes a text that is no text. SQLite does not notice it, so it is an error of the value and not of the file.
fn unreadable(error: rusqlite::Error) -> LedgerError {
    use rusqlite::Error::{FromSqlConversionFailure, InvalidColumnType, Utf8Error};
    match error {
        FromSqlConversionFailure(..) | InvalidColumnType(..) | Utf8Error(..) => {
            LedgerError::Corrupt(format!("the stored measurement does not read: {error}"))
        }
        other => other.into(),
    }
}

/// Refuses a profile that does not explain itself: a reading twice, a missing value or a limit without a reason, a reason
/// that names a reading that is not there, or a time ahead of the clock. Returns the time in the stored form.
fn check(profile: &Value, now_ms: i64) -> Result<String> {
    check_contract("HardwareProfile", profile)?;
    let typed: HardwareProfile = serde_json::from_value(profile.clone())
        .map_err(|error| LedgerError::Internal(error.to_string()))?;
    let mut readings = BTreeSet::new();
    let explained = |reading: &str| {
        typed
            .reasons
            .iter()
            .any(|reason| reason.limit.is_none() && reason.reading_id.as_deref() == Some(reading))
    };
    for (index, reading) in typed.readings.iter().enumerate() {
        if !readings.insert(reading.reading_id.as_str()) {
            return Err(rule(
                format!("/readings/{index}/reading_id"),
                "this reading is there twice",
            ));
        }
        if reading.value.is_none() && reading.spread.is_some() {
            return Err(rule(
                format!("/readings/{index}/spread"),
                "a reading without a value has no spread",
            ));
        }
        if reading.value.is_none() && !explained(&reading.reading_id) {
            return Err(rule(
                format!("/readings/{index}"),
                "a reading without a value needs a reason",
            ));
        }
    }
    let mut limits = BTreeSet::new();
    for (index, reason) in profile["reasons"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        if let Some(reading) = reason["reading_id"].as_str()
            && !readings.contains(reading)
        {
            return Err(rule(
                format!("/reasons/{index}/reading_id"),
                "there is no such reading in this profile",
            ));
        }
        limits.extend(reason["limit"].as_str());
    }
    for limit in profile["limits"].as_object().into_iter().flatten() {
        if !limits.contains(limit.0.as_str()) {
            return Err(rule(
                format!("/limits/{}", limit.0),
                "this limit needs a reason",
            ));
        }
    }
    let given = profile["measured_utc"].as_str().unwrap_or_default();
    let measured = utc_input("/measured_utc", given)?;
    if utc_millis(&measured).is_none_or(|millis| millis > now_ms + AHEAD_MS) {
        return Err(rule(
            "/measured_utc".into(),
            "this time has not come yet; look at the clock of this computer",
        ));
    }
    Ok(measured)
}

fn rule(path: String, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path,
        message: message.into(),
    }
}
