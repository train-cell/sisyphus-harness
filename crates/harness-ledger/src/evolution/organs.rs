//! The account of each plugin or part: how much it is used, what it costs, and whether it is still needed (plan §9.3, §10.7).
//! What was really used is read from the telemetry of real work. A pinned organ is never archived or disabled.

use crate::clock::utc_input;
use crate::codec::{check_id, enum_of, fitting, is_sha256_hex, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::lists::{Page, page_of};
use harness_protocol::contracts_generated::artifact_generated::OriginKind;
use harness_protocol::contracts_generated::organ_generated::{OrganKind, OrganState};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};

const COLUMNS: &str =
    "organ_id, organ_kind, provenance, state, state_since_utc, pinned, invocations_30d, errors_30d,
    avg_prompt_tokens, avg_wall_ms, last_used_utc, installed_sha256, state_before";

/// The account of one organ (contract `OrganMetrics`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganMetrics {
    pub organ_id: String,
    pub organ_kind: OrganKind,
    pub provenance: OriginKind,
    pub state: OrganState,
    /// An organ that was never used is old only from this moment on.
    pub state_since_utc: String,
    /// The state that it had until then. Only `archived` and `disabled` say that it was away: a new version of an active one begins its days
    /// again and gives `active`. None for a new account, and for one of an older program.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_before: Option<OrganState>,
    pub pinned: bool,
    pub invocations_30d: i64,
    pub errors_30d: i64,
    pub avg_prompt_tokens: i64,
    pub avg_wall_ms: i64,
    pub last_used_utc: Option<String>,
    pub installed_sha256: String,
}

/// What a curator writes about an organ. Whether it is pinned is not its decision, so that is no part of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganReport {
    pub organ_id: String,
    pub organ_kind: OrganKind,
    pub provenance: OriginKind,
    pub state: OrganState,
    pub state_since_utc: String,
    pub invocations_30d: i64,
    pub errors_30d: i64,
    pub avg_prompt_tokens: i64,
    pub avg_wall_ms: i64,
    pub last_used_utc: Option<String>,
    pub installed_sha256: String,
}

/// Writes the account of an organ, new or known. A pinned one is neither archived nor disabled. What it was before is no word of the
/// curator: the account that is there says it, whenever the state or the moment of its beginning changes.
pub fn record(ledger: &Ledger, report: &OrganReport) -> Result<OrganMetrics> {
    ledger.write(|tx| record_in(tx, report))
}

pub fn record_in(tx: &Transaction<'_>, report: &OrganReport) -> Result<OrganMetrics> {
    check_id("/organ_id", &report.organ_id)?;
    if !is_sha256_hex(&report.installed_sha256) {
        return Err(refused(
            "/installed_sha256",
            "a version is named by its SHA-256",
        ));
    }
    if [
        report.invocations_30d,
        report.errors_30d,
        report.avg_prompt_tokens,
        report.avg_wall_ms,
    ]
    .iter()
    .any(|count| *count < 0)
    {
        return Err(refused("/invocations_30d", "a count is not below zero"));
    }
    if matches!(report.state, OrganState::Archived | OrganState::Disabled) {
        check_not_pinned(tx, &report.organ_id)?;
    }
    let since = utc_input("/state_since_utc", &report.state_since_utc)?;
    let last_used = report
        .last_used_utc
        .as_deref()
        .map(|time| utc_input("/last_used_utc", time))
        .transpose()?;
    tx.execute(
        "INSERT INTO organ_metrics (organ_id, organ_kind, provenance, state, state_since_utc, invocations_30d, errors_30d,
             avg_prompt_tokens, avg_wall_ms, last_used_utc, installed_sha256)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(organ_id) DO UPDATE SET organ_kind = excluded.organ_kind, provenance = excluded.provenance,
             state_before = CASE WHEN state = excluded.state AND state_since_utc = excluded.state_since_utc
                 THEN state_before ELSE state END,
             state = excluded.state, state_since_utc = excluded.state_since_utc, invocations_30d = excluded.invocations_30d,
             errors_30d = excluded.errors_30d, avg_prompt_tokens = excluded.avg_prompt_tokens,
             avg_wall_ms = excluded.avg_wall_ms, last_used_utc = excluded.last_used_utc,
             installed_sha256 = excluded.installed_sha256",
        params![
            report.organ_id,
            text_of(&report.organ_kind)?,
            text_of(&report.provenance)?,
            text_of(&report.state)?,
            since,
            report.invocations_30d,
            report.errors_30d,
            report.avg_prompt_tokens,
            report.avg_wall_ms,
            last_used,
            report.installed_sha256
        ],
    )?;
    fitting("OrganMetrics", load(tx, &report.organ_id)?)
}

/// Pins an organ, or lets it go. A pinned one that was archived stays archived until somebody restores it.
pub fn pin_in(tx: &Transaction<'_>, organ_id: &str, pinned: bool) -> Result<OrganMetrics> {
    tx.execute(
        "UPDATE organ_metrics SET pinned = ?2 WHERE organ_id = ?1",
        params![organ_id, i64::from(pinned)],
    )?;
    load(tx, organ_id)
}

/// Refuses to put a pinned organ away. An organ without an account is not pinned.
pub fn check_free(ledger: &Ledger, organ_id: &str) -> Result<()> {
    ledger.read(|connection| check_not_pinned(connection, organ_id))
}

fn check_not_pinned(connection: &Connection, organ_id: &str) -> Result<()> {
    let is_pinned = connection
        .query_row(
            "SELECT pinned FROM organ_metrics WHERE organ_id = ?1",
            [organ_id],
            |row| row.get::<_, bool>(0),
        )
        .optional()?;
    if is_pinned == Some(true) {
        return Err(refused("/state", "a pinned organ is kept"));
    }
    Ok(())
}

pub fn get(ledger: &Ledger, organ_id: &str) -> Result<OrganMetrics> {
    ledger.read(|connection| load(connection, organ_id))
}

/// The accounts of all organs, a page at a time.
pub fn list(ledger: &Ledger, limit: u32, after: Option<&str>) -> Result<Page<OrganMetrics>> {
    page_of(
        ledger,
        "SELECT organ_id FROM organ_metrics WHERE organ_id > ?1 ORDER BY organ_id LIMIT ?2",
        after,
        limit,
        load,
    )
}

fn load(connection: &Connection, id: &str) -> Result<OrganMetrics> {
    let sql = format!("SELECT {COLUMNS} FROM organ_metrics WHERE organ_id = ?1");
    let (mut organ, [kind, provenance, state], before) = connection
        .query_row(&sql, [id], organ_of)
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("organ {id}")))?;
    organ.organ_kind = enum_of(&kind)?;
    organ.provenance = enum_of(&provenance)?;
    organ.state = enum_of(&state)?;
    organ.state_before = before.as_deref().map(enum_of).transpose()?;
    Ok(organ)
}

/// An account whose words are read, and the ones that still have to become a kind, an origin, a state and a state before it.
type Read = (OrganMetrics, [String; 3], Option<String>);

fn organ_of(row: &Row<'_>) -> rusqlite::Result<Read> {
    let organ = OrganMetrics {
        organ_id: row.get(0)?,
        organ_kind: OrganKind::SkillHook,
        provenance: OriginKind::Human,
        state: OrganState::Active,
        state_since_utc: row.get(4)?,
        state_before: None,
        pinned: row.get(5)?,
        invocations_30d: row.get(6)?,
        errors_30d: row.get(7)?,
        avg_prompt_tokens: row.get(8)?,
        avg_wall_ms: row.get(9)?,
        last_used_utc: row.get(10)?,
        installed_sha256: row.get(11)?,
    };
    Ok((organ, [row.get(1)?, row.get(2)?, row.get(3)?], row.get(12)?))
}

fn refused(path: &str, message: &str) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

/// What real work did with one organ since a moment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OrganUse {
    pub organ_id: String,
    /// Runs in which it was used, and how many of them failed.
    pub uses: i64,
    pub errors: i64,
    /// Corrections of the person: it was used and should not have been, or the other way around.
    pub wrong: i64,
    pub missed: i64,
    /// Runs that had it at hand, whether they used it or not. Without them nobody can say that nobody needs it.
    pub offered: i64,
    /// What it added to the prompt, on average. None when no run said it.
    pub avg_prompt_tokens: Option<i64>,
    pub avg_wall_ms: Option<i64>,
    pub last_used_utc: Option<String>,
    /// The last time that a scheduled job used it.
    pub last_used_by_cron_utc: Option<String>,
}

/// The use of every organ since a moment, by ID. Only what a person or a scheduled job started counts: a trial or a test of the
/// harness would keep alive what nobody needs. A run says in `metadata.organs` of its last event what it used:
/// `{"used": [{"part_id": "skill.fix-test", "tokens": 210}], "offered": ["skill.dates"], "wrong": [], "missed": []}`, where the number is
/// what it added to the prompt, and what is offered was at hand and idle.
/// No ID is the name of a member: the ledger refuses metadata with a member that is named like a credential, and a skill may be about one.
pub fn usage(ledger: &Ledger, since_utc: &str) -> Result<Vec<OrganUse>> {
    let since = utc_input("/since_utc", since_utc)?;
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "WITH real AS MATERIALIZED (
               SELECT event_id, event_kind, origin_id, ts_utc, wall_ms, metadata_json FROM telemetry_events
               WHERE ts_utc >= ?1 AND origin_id IN ('user', 'cron_run') AND json_type(metadata_json, '$.organs') = 'object'),
             said AS (
               SELECT j.value ->> '$.part_id' AS organ_id, 'used' AS what, r.event_id, r.event_kind, r.origin_id, r.ts_utc, r.wall_ms,
                      CASE WHEN json_type(j.value, '$.tokens') = 'integer' AND j.value ->> '$.tokens' >= 0
                           THEN j.value ->> '$.tokens' END AS tokens
               FROM real r, json_each(r.metadata_json, '$.organs.used') j
               WHERE r.event_kind IN ('task_done', 'task_fail') AND json_type(r.metadata_json, '$.organs.used') = 'array'
                 AND CASE WHEN j.type = 'object' THEN json_type(j.value, '$.part_id') = 'text' END
               UNION ALL
               SELECT j.value, 'offered', r.event_id, r.event_kind, r.origin_id, r.ts_utc, NULL, NULL
               FROM real r, json_each(r.metadata_json, '$.organs.offered') j
               WHERE r.event_kind IN ('task_done', 'task_fail') AND j.type = 'text'
                 AND json_type(r.metadata_json, '$.organs.offered') = 'array'
               UNION ALL
               SELECT j.value, 'wrong', r.event_id, r.event_kind, r.origin_id, r.ts_utc, NULL, NULL
               FROM real r, json_each(r.metadata_json, '$.organs.wrong') j
               WHERE j.type = 'text' AND json_type(r.metadata_json, '$.organs.wrong') = 'array'
               UNION ALL
               SELECT j.value, 'missed', r.event_id, r.event_kind, r.origin_id, r.ts_utc, NULL, NULL
               FROM real r, json_each(r.metadata_json, '$.organs.missed') j
               WHERE j.type = 'text' AND json_type(r.metadata_json, '$.organs.missed') = 'array')
             SELECT organ_id, sum(what = 'used'), sum(what = 'used' AND event_kind = 'task_fail'), sum(what = 'wrong'),
                    sum(what = 'missed'), count(DISTINCT CASE WHEN what IN ('used', 'offered') THEN event_id END),
                    CAST(round(avg(tokens)) AS INTEGER), CAST(round(avg(wall_ms)) AS INTEGER),
                    max(CASE WHEN what = 'used' THEN ts_utc END),
                    max(CASE WHEN what = 'used' AND origin_id = 'cron_run' THEN ts_utc END)
             FROM said GROUP BY organ_id ORDER BY organ_id",
        )?;
        let rows = statement.query_map([since], |row| {
            Ok(OrganUse {
                organ_id: row.get(0)?,
                uses: row.get(1)?,
                errors: row.get(2)?,
                wrong: row.get(3)?,
                missed: row.get(4)?,
                offered: row.get(5)?,
                avg_prompt_tokens: row.get(6)?,
                avg_wall_ms: row.get(7)?,
                last_used_utc: row.get(8)?,
                last_used_by_cron_utc: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}
