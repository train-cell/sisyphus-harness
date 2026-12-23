//! What keeps the harness from improving itself without end (plan §10.6, H10): work that it started for its own sake never
//! starts more of it, a case gets three trials, one part gets one trial a day, and a day has a limit.

use crate::error::{Code, GuardError, Result};
use crate::killswitch::Part;
use crate::limits::Trials;
use harness_ledger::trials::{self, History, NewTrial, TrialRecord};
use harness_ledger::{Ledger, LedgerError, Transaction};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;

const HOUR_MS: i64 = 3600 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;

/// An experiment that somebody wants to begin.
#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
    /// The case: failures with one cause.
    pub cluster_id: String,
    pub artifact_id: String,
    pub part: Part,
    /// Where the work comes from that asks, then where the work comes from that started it, up to the first one.
    pub origins: Vec<OriginId>,
}

/// Every name is written here, so a new origin does not compile until somebody decides about it.
const fn is_ignored(origin: OriginId) -> bool {
    match origin {
        OriginId::User | OriginId::CronRun => false,
        // The harness's own work, and work that only repeats or invents something.
        OriginId::EvalRun
        | OriginId::EvolveTrial
        | OriginId::GrowthTrial
        | OriginId::CuratorJob
        | OriginId::Replay
        | OriginId::Test => true,
    }
}

/// Work may lead to a trial only when neither it nor anything above it is work of the harness for itself.
pub fn check_origins(origins: &[OriginId]) -> Result<()> {
    if origins.is_empty() {
        return Err(GuardError::new(
            Code::InvalidInput,
            "say where the work comes from",
        ));
    }
    if origins.iter().copied().any(is_ignored) {
        return Err(GuardError::new(
            Code::OriginIgnored,
            "work of the harness for itself does not start a trial",
        ));
    }
    Ok(())
}

fn check_history(limits: &Trials, history: &History, now_ms: i64) -> Result<()> {
    if history.of_cluster >= i64::from(limits.max_per_cluster) {
        return Err(GuardError::new(
            Code::TrialLimit,
            format!("this case had its {} trials", limits.max_per_cluster),
        ));
    }
    // A last trial in the future comes from a clock that was set back. It counts as a recent one.
    let rest_ms = i64::from(limits.cooldown_hours).saturating_mul(HOUR_MS);
    if history
        .last_of_artifact_ms
        .is_some_and(|last| now_ms < last.saturating_add(rest_ms))
    {
        return Err(GuardError::new(
            Code::Cooldown,
            format!(
                "this part had a trial in the last {} hours",
                limits.cooldown_hours
            ),
        ));
    }
    if history.since_day_start >= i64::from(limits.max_per_day) {
        return Err(GuardError::new(
            Code::TrialLimit,
            format!("this day had its {} trials", limits.max_per_day),
        ));
    }
    Ok(())
}

/// Begins a trial. The limits are asked in the transaction that writes it, so two askers cannot both be the last one.
pub fn begin_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    limits: &Trials,
    ask: &Ask,
) -> std::result::Result<TrialRecord, LedgerError> {
    check_origins(&ask.origins)?;
    let now_ms = ledger.now_ms();
    let origin = serde_json::to_value(ask.origins[0])
        .ok()
        .and_then(|name| name.as_str().map(str::to_owned))
        .ok_or_else(|| GuardError::new(Code::Internal, "an origin has no name"))?;
    let new = NewTrial {
        cluster_id: ask.cluster_id.clone(),
        artifact_id: ask.artifact_id.clone(),
        part: match ask.part {
            Part::Evolution => "evolution",
            Part::Growth => "growth",
        }
        .to_owned(),
        origin_id: origin,
    };
    let day_start_ms = now_ms.div_euclid(DAY_MS) * DAY_MS;
    trials::begin_in(ledger, tx, &new, day_start_ms, |history| {
        Ok(check_history(limits, history, now_ms)?)
    })
}
