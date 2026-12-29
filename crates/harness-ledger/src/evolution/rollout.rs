//! The way of an accepted change into use (plan §10.1 steps 8 to 11, §10.4). Each step is written here before anything acts on it, and each
//! function looks again at everything that its step stands on. So a program that was killed anywhere goes on with the step that is written.
//!
//! automatic: evaluating → shadow → canary → promoted
//! the owner decides: evaluating → awaiting approval → approved → shadow → canary → promoted
//! a lesson of a person: staged → awaiting approval → approved → promoted
//!
//! The kernel looks at what the ledger cannot know: the switches, the seal, the live files, the levels of the models of this moment.

use crate::clock::{contract_millis, utc_text};
use crate::codec::{canonical, digest, from_stored, to_json, written};
use crate::error::{LedgerError, Result, is_unreadable};
use crate::evolution::brake::{self, Outcome};
use crate::evolution::canary::Verdict;
use crate::evolution::candidates::{
    self, CandidateRecord, CandidateStatus as Status, Columns, Evidence, TrustRing,
};
use crate::evolution::gate;
use crate::evolution::look::{self, Heard, Look, Rules, Steps};
use crate::evolution::proposals::{self, Proposal};
use crate::journal::{self, JournalRow, Safe};
use crate::ledger::Ledger;
use crate::runs::{is_real_work, origins_in};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A run writes down at most so many choices of a version that is only watched.
const MOST_CHOICES: i64 = 50;
const LONGEST_CHOICE: usize = 128;
/// Why a change ends of which nobody can say any more what it is.
const DOES_NOT_READ: &str = "a part of its record does not read";
/// The new version could not choose at all.
pub const NO_CHOICE: &str = "error";

/// Who says the last word about a change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecidedBy {
    Automatic,
    Owner,
}

impl DecidedBy {
    const fn word(self) -> &'static str {
        match self {
            Self::Automatic => "automatic",
            Self::Owner => "owner",
        }
    }
}

/// How far a change has come.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rollout {
    pub candidate_id: String,
    pub decided_by: DecidedBy,
    /// The word of the gate that it goes on. `None` for a lesson.
    pub decision_sha256: Option<String>,
    /// The lowest level of its authors: when it began, and then when it came into use.
    pub level: i64,
    pub pilot_project_id: Option<String>,
    pub approved_at: Option<String>,
    pub shadow_at: Option<String>,
    pub canary_at: Option<String>,
    pub promoted_at: Option<String>,
    pub undo_reason: Option<String>,
    pub look: Option<Look>,
}

/// What the yes of the owner stands for. The kernel makes its mark over it.
#[must_use]
pub fn yes_of(candidate: &CandidateRecord, decision_sha256: Option<&str>, at: &str) -> Value {
    serde_json::json!({
        "candidate_id": candidate.candidate_id,
        "artifact_id": candidate.artifact_id,
        "baseline_sha256": candidate.baseline_sha256,
        "candidate_sha256": candidate.candidate_sha256,
        "decision_sha256": decision_sha256,
        "approved_at": at,
    })
}

/// The newest word of the gate as the kernel marks it, and the mark that stands beside it. The digest is the one of the whole word, so the
/// mark holds for this version, the one before it and whoever decides.
pub fn word(ledger: &Ledger, candidate_id: &str) -> Result<Option<(Value, Option<String>)>> {
    ledger.read(|connection| word_on(connection, candidate_id))
}

pub fn word_on(
    connection: &Connection,
    candidate_id: &str,
) -> Result<Option<(Value, Option<String>)>> {
    let Some(said) = gate::latest_on(connection, candidate_id)? else {
        return Ok(None);
    };
    let sql = "SELECT decision_mark FROM gate_decisions WHERE candidate_id = ?1 ORDER BY decision_number DESC LIMIT 1";
    let mark = connection.query_row(sql, [candidate_id], |row| written(row, 0))?;
    let word =
        serde_json::json!({"candidate_id": candidate_id, "gate_decision_sha256": digest(&said)});
    Ok(Some((word, mark)))
}

/// Writes the mark of the kernel beside the newest word of the gate, in the transaction in which that word was written.
pub fn mark_word_in(tx: &Transaction<'_>, candidate_id: &str, mark: &str) -> Result<()> {
    tx.execute(
        "UPDATE gate_decisions SET decision_mark = ?2
         WHERE decision_number = (SELECT max(decision_number) FROM gate_decisions WHERE candidate_id = ?1)",
        [candidate_id, mark],
    )?;
    Ok(())
}

fn rule(path: &str, message: impl Into<String>) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

/// The digest of the newest word of the gate, when it is an accept for exactly this version.
pub fn accepted_on(connection: &Connection, candidate: &CandidateRecord) -> Result<Option<String>> {
    let found = gate::latest_on(connection, &candidate.candidate_id)?.filter(|said| {
        said["decision"] == "accept"
            && said["candidate_sha256"] == candidate.candidate_sha256.as_str()
            && said["baseline_sha256"].as_str() == candidate.baseline_sha256.as_deref()
    });
    Ok(found.map(|said| digest(&said)))
}

/// What the gate has said about who decides. A change that the gate has not accepted has nobody.
pub fn who_decides(connection: &Connection, candidate: &CandidateRecord) -> Result<DecidedBy> {
    let said = gate::latest_on(connection, &candidate.candidate_id)?;
    let is_automatic = said.is_some_and(|said| said["decides"] == "automatic");
    Ok(if is_automatic {
        DecidedBy::Automatic
    } else {
        DecidedBy::Owner
    })
}

/// The accept of the gate that this change goes on, unless it is a lesson. An older one does not count.
fn accept_for(connection: &Connection, candidate: &CandidateRecord) -> Result<Option<String>> {
    if candidate.is_lesson() {
        return Ok(None);
    }
    accepted_on(connection, candidate)?
        .map(Some)
        .ok_or(LedgerError::ApprovalRequired(
            "the gate has not accepted this version".into(),
        ))
}

/// Puts an accepted change before the owner, or a lesson.
pub fn ask_owner_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    level: i64,
) -> Result<()> {
    let candidate = candidates::load(tx, candidate_id)?;
    let decision = accept_for(tx, &candidate)?;
    write_row(
        tx,
        candidate_id,
        DecidedBy::Owner,
        decision.as_deref(),
        level,
    )?;
    step(ledger, tx, candidate_id, Status::AwaitingApproval)
}

/// The yes of the owner. It is bound to this version and to this word of the gate, and `mark` says that the kernel wrote it.
pub fn approve_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    approved_at: &str,
    mark: &str,
) -> Result<()> {
    let candidate = candidates::load(tx, candidate_id)?;
    let decision = accept_for(tx, &candidate)?;
    let changed = tx.execute(
        "UPDATE rollouts SET approved_at = ?2, approval_mark = ?3 WHERE candidate_id = ?1 AND decision_sha256 IS ?4 AND decided_by = 'owner'",
        params![candidate_id, approved_at, mark, decision],
    )?;
    if changed == 0 {
        return Err(LedgerError::StaleBase);
    }
    step(ledger, tx, candidate_id, Status::Approved)
}

/// The yes of the owner as it was written down.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Yes {
    /// Nobody has said it.
    None,
    /// The moment, and the mark that the kernel checks before each step.
    Marked(String, String),
    /// A moment without a mark, or a mark without a moment. The kernel writes both at once, so somebody else wrote this.
    Halved,
}

pub fn yes(ledger: &Ledger, candidate_id: &str) -> Result<Yes> {
    let sql = "SELECT approved_at, approval_mark FROM rollouts WHERE candidate_id = ?1";
    let found: Option<(Option<String>, Option<String>)> = ledger.read(|connection| {
        let read = |row: &Row<'_>| Ok((row.get(0)?, row.get(1)?));
        Ok(connection.query_row(sql, [candidate_id], read).optional()?)
    })?;
    Ok(match found {
        None | Some((None, None)) => Yes::None,
        Some((Some(at), Some(mark))) => Yes::Marked(at, mark),
        Some(_) => Yes::Halved,
    })
}

/// From here on one project shows what the new version would choose. A change on which nobody has to decide begins its way here.
pub fn shadow_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    pilot_project_id: &str,
    level: i64,
) -> Result<()> {
    let candidate = candidates::load(tx, candidate_id)?;
    if candidate.is_lesson() {
        return Err(rule(
            "/candidate_id",
            "a lesson goes into use as soon as its person says yes",
        ));
    }
    let decision = accept_for(tx, &candidate)?;
    if candidate.status == Status::Evaluating {
        if who_decides(tx, &candidate)? != DecidedBy::Automatic {
            return Err(LedgerError::ApprovalRequired(
                "the owner decides about this change".into(),
            ));
        }
        check_worth(tx, candidate_id)?;
        write_row(
            tx,
            candidate_id,
            DecidedBy::Automatic,
            decision.as_deref(),
            level,
        )?;
    }
    tx.execute(
        "UPDATE rollouts SET pilot_project_id = ?2, shadow_at = ?3 WHERE candidate_id = ?1",
        params![candidate_id, pilot_project_id, ledger.now()],
    )?;
    step(ledger, tx, candidate_id, Status::Shadow)
}

fn write_row(
    tx: &Transaction<'_>,
    candidate_id: &str,
    decided_by: DecidedBy,
    decision_sha256: Option<&str>,
    level: i64,
) -> Result<()> {
    // A change that was undecided and was accepted later begins anew.
    tx.execute(
        "INSERT OR REPLACE INTO rollouts (candidate_id, decided_by, decision_sha256, level) VALUES (?1, ?2, ?3, ?4)",
        params![candidate_id, decided_by.word(), decision_sha256, level],
    )?;
    Ok(())
}

/// The level that the models have now. A change can wait for weeks, and by then they may do less, or more.
pub fn keep_level_in(tx: &Transaction<'_>, candidate_id: &str, level: i64) -> Result<()> {
    tx.execute(
        "UPDATE rollouts SET level = ?2 WHERE candidate_id = ?1",
        params![candidate_id, level],
    )?;
    Ok(())
}

/// Nobody has to decide about it, so it has to be worth what its trial has really cost (plan §10.5). An owner who says yes sees the costs.
fn check_worth(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    crate::evolution::accounts::record_cost_in(tx, candidate_id)?;
    let is_worth_it = crate::evolution::economics::get_on(tx, candidate_id)?
        .is_some_and(|economics| economics.exempt_reason.is_some() || economics.expects_to_pay());
    if is_worth_it {
        return Ok(());
    }
    Err(rule(
        "/economics",
        "the saving that is expected in 30 days is not more than the trial has cost",
    ))
}

/// Whether a change may take this step now. The switch to a new version happens outside of the ledger, so it is asked before.
pub fn check_step(
    connection: &Connection,
    candidate_id: &str,
    to: Status,
) -> Result<CandidateRecord> {
    candidates::check_step(connection, candidate_id, to)
}

/// Asked once more in the transaction in which the switch begins, because the last question was before it. The version that comes has to be
/// the one that was judged, in the place of the one that it was compared with.
pub(crate) fn check_switch(
    tx: &Transaction<'_>,
    candidate_id: &str,
    artifact_id: &str,
    old_sha256: Option<&str>,
    new_sha256: &str,
) -> Result<()> {
    let candidate = check_step(tx, candidate_id, Status::Promoted)?;
    let is_same = candidate.artifact_id == artifact_id
        && candidate.candidate_sha256 == new_sha256
        && candidate.baseline_sha256.as_deref() == old_sha256;
    if is_same {
        Ok(())
    } else {
        Err(LedgerError::StaleBase)
    }
}

/// A person has merged a change of the core, and the kernel has seen its files in the checkout. No switch of the store belongs to it, and the
/// steps in between are for versions that the store gives out.
pub fn merged_in(ledger: &Ledger, tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    let candidate = candidates::must_have(tx, candidate_id)?;
    if candidate.status != Status::Approved || candidate.trust_ring != Some(TrustRing::Ring1) {
        return Err(rule(
            "/candidate_id",
            "only a change of the core that its owner has said yes to can be merged",
        ));
    }
    comes_into_use_in(ledger, tx, &candidate)
}

fn step(ledger: &Ledger, tx: &Transaction<'_>, candidate_id: &str, to: Status) -> Result<()> {
    candidates::move_to_in(ledger, tx, candidate_id, to, &Evidence::default()).map(drop)
}

// ---------- shadow ----------

/// Something that both versions had to choose in a run. The old one was used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub what: String,
    pub old_choice: String,
    pub new_choice: String,
}

/// Writes down what the new version would have chosen. The words are codes, names and numbers, never text of a conversation.
pub fn note_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    run_id: &str,
    choices: &[Choice],
) -> Result<()> {
    let candidate = candidates::load(tx, candidate_id)?;
    if candidate.status != Status::Shadow {
        return Err(rule("/candidate_id", "nobody watches this change"));
    }
    let pilot = load_on(tx, candidate_id)?.pilot_project_id;
    let takes_part = place_of(tx, run_id)?.is_some_and(|place| place.is_in(pilot.as_deref()));
    if !takes_part {
        return Err(rule("/run_id", "this run takes no part in it"));
    }
    for (index, choice) in choices.iter().enumerate() {
        for (name, word) in [
            ("what", &choice.what),
            ("old_choice", &choice.old_choice),
            ("new_choice", &choice.new_choice),
        ] {
            if !is_a_code(word) {
                return Err(rule(
                    &format!("/choices/{index}/{name}"),
                    "a choice is a code, a name or a number",
                ));
            }
        }
        tx.execute(
            "INSERT INTO shadow_choices (candidate_id, run_id, what, old_choice, new_choice, noted_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (candidate_id, run_id, what) DO NOTHING",
            params![candidate_id, run_id, choice.what, choice.old_choice, choice.new_choice, ledger.now()],
        )?;
    }
    let sql = "SELECT count(*) FROM shadow_choices WHERE candidate_id = ?1 AND run_id = ?2";
    let kept: i64 = tx.query_row(sql, [candidate_id, run_id], |row| row.get(0))?;
    if kept > MOST_CHOICES {
        return Err(rule("/choices", "a run writes down at most 50 choices"));
    }
    Ok(())
}

fn is_a_code(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= LONGEST_CHOICE
        && word
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:/@+-".contains(&byte))
}

/// What the shadow has shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Watched {
    /// Sessions in which both versions had to choose.
    pub sessions: i64,
    pub choices: i64,
    /// Of the choices, how many were not the same.
    pub different: i64,
    /// The new version could not choose.
    pub errors: i64,
}

pub fn watched_on(connection: &Connection, candidate_id: &str) -> Result<Watched> {
    let sql = "SELECT count(DISTINCT r.session_id), count(*), coalesce(sum(c.old_choice != c.new_choice), 0), coalesce(sum(c.new_choice = ?2), 0)
               FROM shadow_choices c JOIN runs r USING (run_id) WHERE c.candidate_id = ?1";
    Ok(
        connection.query_row(sql, params![candidate_id, NO_CHOICE], |row| {
            Ok(Watched {
                sessions: row.get(0)?,
                choices: row.get(1)?,
                different: row.get(2)?,
                errors: row.get(3)?,
            })
        })?,
    )
}

// ---------- canary ----------

/// A share of the new sessions of the project gets the new version from here on.
pub fn canary_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    rules: &Rules,
) -> Result<()> {
    let candidate = candidates::load(tx, candidate_id)?;
    accept_for(tx, &candidate)?;
    step(ledger, tx, candidate_id, Status::Canary)?;
    let now = ledger.now();
    tx.execute(
        "UPDATE rollouts SET canary_at = ?2, sessions_before = ?3 WHERE candidate_id = ?1",
        params![candidate_id, now, newest_session(tx)?],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO canary_state (candidate_id, share, started_utc, pilot_project_id)
         SELECT candidate_id, ?2, ?3, pilot_project_id FROM rollouts WHERE candidate_id = ?1",
        params![candidate_id, rules.share, now],
    )?;
    Ok(())
}

/// The number of the newest session. All that begin from now on have a higher one, whatever the clock says.
fn newest_session(tx: &Transaction<'_>) -> Result<i64> {
    let sql = "SELECT coalesce(max(rowid), 0) FROM sessions";
    Ok(tx.query_row(sql, [], |row| row.get(0))?)
}

/// Where a run stands: the session of the task that it belongs to.
struct Place {
    session_id: String,
    session_number: i64,
    project_id: Option<String>,
}

impl Place {
    fn is_in(&self, pilot: Option<&str>) -> bool {
        pilot.is_some() && self.project_id.as_deref() == pilot
    }
}

/// `None` for a run that is not the work of a person or of the calendar, or that stands below one that is not. Trials, checks and jobs of the
/// harness always have the live version, and they never count.
fn place_of(connection: &Connection, run_id: &str) -> Result<Option<Place>> {
    if !is_real_work(&origins_in(connection, run_id)?) {
        return Ok(None);
    }
    let sql = "WITH RECURSIVE above(run_id, step) AS (
                 SELECT ?1, 0 UNION ALL
                 SELECT r.parent_run_id, a.step + 1 FROM runs r JOIN above a USING (run_id) WHERE r.parent_run_id IS NOT NULL AND a.step < 1000)
               SELECT s.session_id, s.rowid, s.project_id FROM above a JOIN runs r USING (run_id) JOIN sessions s USING (session_id)
               ORDER BY a.step DESC LIMIT 1";
    let place = connection
        .query_row(sql, [run_id], |row| {
            Ok(Place {
                session_id: row.get(0)?,
                session_number: row.get(1)?,
                project_id: row.get(2)?,
            })
        })
        .optional()?;
    Ok(place)
}

/// A version that a run has to use, other than the live one or beside it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Served {
    pub artifact_id: String,
    pub candidate_id: String,
    /// `None`: the part is not there.
    pub sha256: Option<String>,
    /// `old`, `new`, `kept` for a session that was there before the change came into use, or `shadow` for one that only shows what it would
    /// choose.
    pub arm: String,
}

/// The changes that are watched or tried where a run works.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Open {
    changes: Vec<(Tried, Proposal)>,
    /// Changes that ended here, because a part of their record does not read.
    pub unreadable: Vec<String>,
}

impl Open {
    pub fn in_canary(&self) -> impl Iterator<Item = &str> {
        let all = self.changes.iter().map(|(_, one)| &one.candidate);
        all.filter(|one| one.status == Status::Canary)
            .map(|one| one.candidate_id.as_str())
    }
}

/// The open changes that a run could get. One whose record does not read ends: nobody can say any more what it is, so nobody gets it, and no
/// session waits for it.
pub fn open_for_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: &str,
    rules: &Rules,
) -> Result<Open> {
    place_of(tx, run_id)?.map_or_else(
        || Ok(Open::default()),
        |place| open_in(ledger, tx, &place, rules),
    )
}

fn open_in(ledger: &Ledger, tx: &Transaction<'_>, place: &Place, rules: &Rules) -> Result<Open> {
    let mut found = Open::default();
    let mut statement = tx.prepare_cached(
        "SELECT candidate_id FROM evolution_candidates WHERE status IN ('shadow', 'canary') ORDER BY candidate_id",
    )?;
    let open = statement.query_map([], |row| written(row, 0))?;
    let open: Vec<Option<String>> = open.collect::<rusqlite::Result<_>>()?;
    for candidate_id in open.into_iter().flatten() {
        let read = unless_damaged(tried_on(tx, &candidate_id).and_then(|tried| {
            load_on(tx, &candidate_id)?;
            let is_here = place.is_in(tried.pilot.as_deref());
            let proposal = is_here.then(|| proposals::load(tx, &candidate_id));
            Ok(proposal.transpose()?.map(|proposal| (tried, proposal)))
        }))?;
        match read {
            Some(here) => found.changes.extend(here),
            // While its files are switched it cannot end. The next session comes by again.
            None if journal::is_under_way(ledger, tx, &candidate_id)? => {}
            None => {
                cut_short_in(ledger, tx, &candidate_id, DOES_NOT_READ, Some(rules))?;
                found.unreadable.push(candidate_id);
            }
        }
    }
    Ok(found)
}

/// Which versions a run has to use. What is not named here has its live version. A session keeps what it got first, also when a change comes
/// into use meanwhile: nothing that a model was told is another text a moment later. Only a version that was taken back goes at once.
/// `may_serve` says for a candidate whether new sessions may get it: a switch that is off, or a brake that holds, takes the new version away
/// from them. `is_whole` says whether the bytes of a stored version are the ones of its digest.
pub fn versions_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: &str,
    rules: &Rules,
    may_serve: impl Fn(&Proposal) -> bool,
    is_whole: impl Fn(&str, &str) -> bool,
) -> Result<Vec<Served>> {
    let mut served = instead_of_left_in(ledger, tx, is_whole)?;
    let Some(place) = place_of(tx, run_id)? else {
        return Ok(served);
    };
    let left: Vec<String> = served.iter().map(|one| one.artifact_id.clone()).collect();
    let is_left = |artifact_id: &str| left.iter().any(|one| one == artifact_id);
    for (tried, proposal) in open_in(ledger, tx, &place, rules)?.changes {
        if is_left(&proposal.candidate.artifact_id) {
            continue;
        }
        let arm = if proposal.candidate.status == Status::Shadow {
            if !may_serve(&proposal) {
                continue;
            }
            "shadow".to_owned()
        } else {
            if place.session_number <= tried.sessions_before {
                continue;
            }
            arm_of(
                ledger,
                tx,
                &proposal,
                &place.session_id,
                tried.share,
                &may_serve,
            )?
        };
        let candidate = proposal.candidate;
        served.push(Served {
            sha256: if arm == "old" {
                candidate.baseline_sha256
            } else {
                Some(candidate.candidate_sha256)
            },
            artifact_id: candidate.artifact_id,
            candidate_id: candidate.candidate_id,
            arm,
        });
    }
    let kept = kept_in(tx, &place)?.into_iter();
    served.extend(kept.filter(|one| !is_left(&one.artifact_id)));
    Ok(served)
}

/// What every run has of the parts whose switch was cut off, also a trial: the version that nobody has said no to, and nothing when its bytes
/// are not known. The live folder can hold anything then.
fn instead_of_left_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    is_whole: impl Fn(&str, &str) -> bool,
) -> Result<Vec<Served>> {
    let mut served = Vec::new();
    for left in journal::left_on(ledger, tx)? {
        // A way back is named after the change that it takes away.
        let change = if left.is_way_back {
            let live = journal::line_on(tx, &left.artifact_id)?.pop();
            live.and_then(|live| live.candidate_id)
        } else {
            left.candidate_id
        };
        // Without a change that reads, the row or the part has to do as a name.
        let change = change.or(left.journal_id);
        served.push(Served {
            candidate_id: change.unwrap_or_else(|| left.artifact_id.clone()),
            sha256: match left.safe {
                Safe::Version(sha256) if is_whole(&left.artifact_id, &sha256) => Some(sha256),
                _ => None,
            },
            artifact_id: left.artifact_id,
            arm: "old".to_owned(),
        });
    }
    Ok(served)
}

/// Where a change is tried, and by how many.
#[derive(Debug, Clone, PartialEq)]
struct Tried {
    pilot: Option<String>,
    sessions_before: i64,
    share: f64,
}

fn tried_on(connection: &Connection, candidate_id: &str) -> Result<Tried> {
    let sql = "SELECT r.pilot_project_id, coalesce(r.sessions_before, 0), coalesce(s.share, 0.0)
               FROM rollouts r LEFT JOIN canary_state s USING (candidate_id) WHERE r.candidate_id = ?1";
    let read = |row: &Row<'_>| {
        Ok(Tried {
            pilot: row.get(0)?,
            sessions_before: row.get(1)?,
            share: row.get(2)?,
        })
    };
    connection
        .query_row(sql, [candidate_id], read)
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("the way of {candidate_id}")))
}

/// The parts of which another version came into use after the session had begun, with the version that it had then. The core is no such part:
/// every session has the program that is there.
fn kept_in(tx: &Transaction<'_>, place: &Place) -> Result<Vec<Served>> {
    let mut statement = tx.prepare_cached(
        "SELECT c.candidate_id, c.artifact_id, c.baseline_sha256
         FROM rollouts r JOIN evolution_candidates c USING (candidate_id)
         WHERE c.status = 'promoted' AND coalesce(c.trust_ring, '') <> 'ring_1' AND r.sessions_there >= ?1
           AND NOT EXISTS (SELECT 1 FROM session_versions v WHERE v.session_id = ?2 AND v.candidate_id = c.candidate_id AND v.arm = 'new')
         ORDER BY (SELECT max(end_number) FROM change_ends e WHERE e.candidate_id = c.candidate_id AND e.outcome IN ('promoted', 'taught'))",
    )?;
    let rows = statement.query_map(params![place.session_number, place.session_id], |row| {
        let (candidate_id, artifact_id) = (written(row, 0)?, written(row, 1)?);
        // Without its names nobody can say which part it is about.
        let Some((candidate_id, artifact_id)) = candidate_id.zip(artifact_id) else {
            return Ok(None);
        };
        Ok(Some(Served {
            candidate_id,
            artifact_id,
            sha256: written(row, 2)?,
            arm: "kept".to_owned(),
        }))
    })?;
    let rows: Vec<Option<Served>> = rows.collect::<rusqlite::Result<_>>()?;
    let mut kept: Vec<Served> = Vec::new();
    for row in rows.into_iter().flatten() {
        // The first change after the beginning of the session says what was live then.
        if kept.iter().all(|one| one.artifact_id != row.artifact_id) {
            kept.push(row);
        }
    }
    Ok(kept)
}

fn arm_of(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    proposal: &Proposal,
    session_id: &str,
    share: f64,
    may_serve: impl Fn(&Proposal) -> bool,
) -> Result<String> {
    let candidate = &proposal.candidate;
    let kept: Option<String> = tx
        .query_row(
            "SELECT arm FROM session_versions WHERE session_id = ?1 AND candidate_id = ?2",
            [session_id, &candidate.candidate_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(arm) = kept {
        return Ok(arm);
    }
    let is_new = is_chosen(&candidate.candidate_id, session_id, share) && may_serve(proposal);
    let arm = if is_new { "new" } else { "old" };
    tx.execute(
        "INSERT INTO session_versions (session_id, candidate_id, arm, decided_at) VALUES (?1, ?2, ?3, ?4)",
        params![session_id, candidate.candidate_id, arm, ledger.now()],
    )?;
    Ok(arm.to_owned())
}

/// The digest of both names decides, so nobody can choose, and two changes do not meet in the same sessions.
#[must_use]
#[allow(clippy::cast_precision_loss)] // The last bits do not matter for a share.
pub fn is_chosen(candidate_id: &str, session_id: &str, share: f64) -> bool {
    let sum = Sha256::digest(format!("{candidate_id}\n{session_id}"));
    let first = sum[..8]
        .iter()
        .fold(0_u64, |number, byte| (number << 8) | u64::from(*byte));
    (first as f64) < share * 2.0_f64.powi(64)
}

/// What the sessions of a canary have shown up to now.
pub fn look_on(connection: &Connection, candidate_id: &str, rules: &Rules) -> Result<Look> {
    let mut steps = Steps::default();
    look_with(
        connection,
        candidate_id,
        rules,
        &mut Heard::with(&mut steps),
    )
}

fn look_with(
    connection: &Connection,
    candidate_id: &str,
    rules: &Rules,
    heard: &mut Heard<'_>,
) -> Result<Look> {
    let old = look::sessions(connection, candidate_id, "old", heard)?;
    let new = look::sessions(connection, candidate_id, "new", heard)?;
    Ok(look::compare(&old, &new, rules))
}

/// Looks at each of these canaries about which there is something new.
pub fn look_at_in<'a>(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidates: impl Iterator<Item = &'a str>,
    rules: &Rules,
) -> Result<()> {
    let mut steps = ledger.steps();
    let mut heard = Heard::with(&mut steps);
    for id in candidates {
        // While its files are switched, nobody moves it. Whatever the sessions say, somebody can take it back when that is done.
        if !journal::is_under_way(ledger, tx, id)? && has_news_in(tx, id)? {
            let look = look_with(tx, id, rules, &mut heard)?;
            heed_in(ledger, tx, id, &look)?;
        }
    }
    Ok(())
}

/// Looks at the sessions of a canary, keeps what they show, and takes the change back when they speak against it.
pub fn look_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    rules: &Rules,
) -> Result<Look> {
    let look = look_on(tx, candidate_id, rules)?;
    heed_in(ledger, tx, candidate_id, &look)?;
    Ok(look)
}

fn heed_in(ledger: &Ledger, tx: &Transaction<'_>, candidate_id: &str, look: &Look) -> Result<()> {
    keep_look_in(tx, candidate_id, look)?;
    if look.verdict != Verdict::RollBack {
        return Ok(());
    }
    let codes = look.triggers.iter().map(|one| &one.code);
    let codes: Vec<&str> = look
        .safety
        .iter()
        .chain(codes)
        .map(String::as_str)
        .collect();
    let reason = format!("the sessions with it were worse: {}", codes.join(", "));
    take_back_in(ledger, tx, candidate_id, &reason)
}

/// Whether the sessions of the canary that this switch brings into use have spoken against it since the last look. Then the change ends here.
pub(crate) fn is_worse_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    row: &JournalRow,
    rules: &Rules,
) -> Result<bool> {
    let Some(id) = &row.candidate_id else {
        return Ok(false);
    };
    let candidate = candidates::columns_on(tx, id)?;
    let is_watched = candidate.is_some_and(|one| one.status == Status::Canary);
    // Without the last look in the record all of them are read again.
    if !is_watched || unless_damaged(has_news_in(tx, id))? == Some(false) {
        return Ok(false);
    }
    // The files have moved, so sessions that do not read stop nothing.
    let Some(look) = unless_damaged(look_on(tx, id, rules))? else {
        return Ok(false);
    };
    // Whoever switches the files asks here whether they may stay, so the switch does not stand in the way of this end.
    journal::let_go(ledger, &row.journal_id);
    heed_in(ledger, tx, id, &look)?;
    Ok(look.verdict == Verdict::RollBack)
}

/// Whether another look would show something else than the last one. To read all sessions of a canary takes long, and every new session asks.
pub fn has_news_in(tx: &Transaction<'_>, candidate_id: &str) -> Result<bool> {
    let sql = "SELECT looked_through FROM rollouts WHERE candidate_id = ?1";
    let through = tx.query_row(sql, [candidate_id], |row| row.get(0));
    let through: Option<i64> = through.optional()?.flatten();
    let (Some(through), Some(_)) = (through, load_on(tx, candidate_id)?.look) else {
        return Ok(true);
    };
    let newest = look::newest_event(tx)?;
    if newest == through {
        return Ok(false);
    }
    // An older backup of the file can be here again, and then its numbers begin anew.
    if newest < through || look::has_news(tx, candidate_id, through)? {
        return Ok(true);
    }
    looked_through_in(tx, candidate_id, newest)?;
    Ok(false)
}

fn looked_through_in(tx: &Transaction<'_>, candidate_id: &str, newest: i64) -> Result<()> {
    tx.execute(
        "UPDATE rollouts SET looked_through = ?2 WHERE candidate_id = ?1",
        params![candidate_id, newest],
    )?;
    Ok(())
}

/// Keeps what the last look has shown, and the end of the canary when there is one.
pub fn keep_look_in(tx: &Transaction<'_>, candidate_id: &str, look: &Look) -> Result<()> {
    let text = canonical(&to_json(look)?);
    tx.execute(
        "UPDATE rollouts SET look_json = ?2 WHERE candidate_id = ?1",
        params![candidate_id, text],
    )?;
    looked_through_in(tx, candidate_id, look::newest_event(tx)?)?;
    let verdict = match look.verdict {
        Verdict::Keep => Some("keep"),
        Verdict::RollBack => Some("roll_back"),
        Verdict::Undecided => None,
    };
    tx.execute(
        "UPDATE canary_state SET sessions_old = ?2, sessions_new = ?3, verdict = ?4 WHERE candidate_id = ?1",
        params![candidate_id, look.old.sessions, look.new.sessions, verdict],
    )?;
    Ok(())
}

/// Whether a step has taken longer than so many days. A clock that was set back makes nothing late.
#[must_use]
pub fn is_over(since_utc: Option<&str>, days: i64, now_ms: i64) -> bool {
    since_utc
        .and_then(contract_millis)
        .is_some_and(|since| now_ms > since.saturating_add(days.saturating_mul(DAY_MS)))
}

// ---------- the end ----------

/// Ends a change that is not the default yet. Nothing has to be put back then: the live version was the old one all the time.
pub fn take_back_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    reason: &str,
) -> Result<()> {
    proposals::check_reason(reason)?;
    let to = match candidates::must_have(tx, candidate_id)?.status {
        Status::Shadow | Status::Canary | Status::Approved => Status::RolledBack,
        _ => Status::Rejected,
    };
    let before = proposals::end_anyway(ledger, tx, candidate_id, to, reason)?;
    brake::note_in(ledger, tx, &before, Outcome::Failed)
}

/// Too few sessions came in time. Nothing is known against the change, so it may be tried again later.
pub fn give_up_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    reason: &str,
) -> Result<()> {
    proposals::end_anyway(ledger, tx, candidate_id, Status::Undecided, reason)?;
    proposals::may_come_again(tx, candidate_id)
}

/// Something else than its sessions ends a change. When it is in a canary they are asked first: what they have shown against it is a failure,
/// which the brake counts, and no change that nobody knows anything against.
fn cut_short_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    id: &str,
    reason: &str,
    rules: Option<&Rules>,
) -> Result<()> {
    let candidate = candidates::columns_on(tx, id)?;
    let is_watched = candidate.is_some_and(|one| one.status == Status::Canary);
    if let Some(rules) = rules.filter(|_| is_watched)
        && let Some(look) = unless_damaged(look_on(tx, id, rules))?
        && look.verdict == Verdict::RollBack
    {
        return heed_in(ledger, tx, id, &look);
    }
    give_up_in(ledger, tx, id, reason)
}

/// Writes down why a change that is in use is taken back, before the version `to` is put in its place. `None` takes the part away. `with` is
/// the change because of which this one goes too: nothing is known against this one then.
pub fn intend_undo_in(
    tx: &Transaction<'_>,
    candidate_id: &str,
    reason: &str,
    to: Option<&str>,
    with: Option<&str>,
) -> Result<()> {
    proposals::check_reason(reason)?;
    let to = to.map_or_else(journal::nothing, str::to_owned);
    tx.execute(
        "INSERT OR REPLACE INTO undos (candidate_id, to_sha256, reason, goes_with) VALUES (?1, ?2, ?3, ?4)",
        params![candidate_id, to, reason, with],
    )?;
    Ok(())
}

/// The live version of a part is another one now. In the same transaction in which the switch is written down as done, the change that it
/// brought is in use, or the changes that it took away are no longer. Only one thing can still refuse it: the change that it brought has ended
/// meanwhile, and then the store puts the version from before back. The files have moved, so a record that does not read stops nothing. The
/// answer names the changes with such a record.
pub(crate) fn switched_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    row: &JournalRow,
    watch: Option<&Rules>,
) -> Result<Vec<String>> {
    let mut moved = end_overtaken(ledger, tx, row, watch)?;
    if let Some(id) = &row.candidate_id {
        if let Some(candidate) = candidates::columns_on(tx, id)? {
            comes_into_use_in(ledger, tx, &candidate)?;
        }
        moved.push(id.clone());
    } else {
        for id in brought_since(tx, row)? {
            take_away_in(ledger, tx, &id, &row.new_sha256)?;
            moved.push(id);
        }
    }
    let mut unreadable = Vec::new();
    for id in moved {
        if unless_damaged(proposals::load(tx, &id))?.is_none() {
            unreadable.push(id);
        }
    }
    Ok(unreadable)
}

fn comes_into_use_in(ledger: &Ledger, tx: &Transaction<'_>, candidate: &Columns) -> Result<()> {
    candidates::settle_in(ledger, tx, candidate, Status::Promoted)?;
    tx.execute(
        "UPDATE rollouts SET promoted_at = ?2, sessions_there = ?3 WHERE candidate_id = ?1",
        params![candidate.candidate_id, ledger.now(), newest_session(tx)?],
    )?;
    brake::note_in(ledger, tx, candidate, Outcome::Promoted)
}

/// A person has taken a merged change of the core out of the code again. The store never had it, so nothing is switched.
pub fn unmerged_in(ledger: &Ledger, tx: &Transaction<'_>, id: &str, reason: &str) -> Result<()> {
    intend_undo_in(tx, id, reason, None, None)?;
    take_away_in(ledger, tx, id, &journal::nothing())
}

/// A change that was in use and is not any more, with the reason that was written down before this switch.
fn take_away_in(ledger: &Ledger, tx: &Transaction<'_>, id: &str, now_live: &str) -> Result<()> {
    let Some(candidate) = candidates::columns_on(tx, id)? else {
        return Ok(());
    };
    if candidate.status != Status::Promoted {
        return Ok(());
    }
    candidates::settle_in(ledger, tx, &candidate, Status::RolledBack)?;
    let sql = "SELECT reason, goes_with IS NOT NULL FROM undos WHERE candidate_id = ?1 AND to_sha256 = ?2";
    let intended: Option<(Option<String>, bool)> = tx
        .query_row(sql, [id, now_live], |row| {
            Ok((written(row, 0)?, row.get(1)?))
        })
        .optional()?;
    let (reason, goes_with) = intended.unwrap_or_default();
    let reason = reason.unwrap_or_else(|| "an older version of the part was put back".into());
    proposals::keep_reason(tx, id, &reason)?;
    let outcome = if goes_with {
        Outcome::Undone
    } else {
        Outcome::Failed
    };
    brake::note_in(ledger, tx, &candidate, outcome)
}

/// An open change of the same part starts from a version that is not the live one any more. Nobody works with that version from here on,
/// and nothing that was measured says anything about the new one. The answer is which ones ended.
fn end_overtaken(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    row: &JournalRow,
    watch: Option<&Rules>,
) -> Result<Vec<String>> {
    let mut statement = tx.prepare_cached(
        "SELECT candidate_id FROM evolution_candidates WHERE artifact_id = ?1 AND candidate_id IS NOT ?2
           AND status IN ('awaiting_approval', 'approved', 'shadow', 'canary') AND baseline_sha256 IS NOT ?3",
    )?;
    let live = (!journal::is_nothing(&row.new_sha256)).then_some(&row.new_sha256);
    let ids = statement.query_map(params![row.artifact_id, row.candidate_id, live], |found| {
        found.get(0)
    })?;
    let ids: Vec<String> = ids.collect::<rusqlite::Result<_>>()?;
    for id in &ids {
        let reason = "another version has become the live one meanwhile";
        cut_short_in(ledger, tx, id, reason, watch)?;
    }
    Ok(ids)
}

/// The changes that this switch takes away: all that came after the version that is live again.
fn brought_since(tx: &Transaction<'_>, row: &JournalRow) -> Result<Vec<String>> {
    let sql = "SELECT rowid FROM promotion_journal WHERE journal_id = ?1";
    let number: i64 = tx.query_row(sql, [&row.journal_id], |found| found.get(0))?;
    let mut line = journal::line_before(tx, &row.artifact_id, number)?;
    let kept = if journal::is_nothing(&row.new_sha256) {
        0
    } else {
        // A version that was not there before comes on top, and takes nothing away.
        let place = line.iter().rposition(|one| one.sha256 == row.new_sha256);
        place.map_or(line.len(), |place| place + 1)
    };
    let gone = line.split_off(kept).into_iter().rev();
    Ok(gone.filter_map(|one| one.candidate_id).collect())
}

/// What is live and what was before, seen from a change that is in use.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Before {
    /// The version before this change. `None` when the part was not there.
    pub sha256: Option<String>,
    /// The changes that came into use after this one, the newest first. Who takes this one back takes them too.
    pub later: Vec<String>,
}

/// `None` when the change is not in use.
pub fn before_on(
    connection: &Connection,
    artifact_id: &str,
    candidate_id: &str,
) -> Result<Option<Before>> {
    let line = journal::line_on(connection, artifact_id)?;
    let mine = |one: &journal::Live| one.candidate_id.as_deref() == Some(candidate_id);
    let Some(place) = line.iter().rposition(mine) else {
        return Ok(None);
    };
    let later = line[place + 1..].iter().rev();
    Ok(Some(Before {
        sha256: place.checked_sub(1).map(|below| line[below].sha256.clone()),
        later: later.filter_map(|one| one.candidate_id.clone()).collect(),
    }))
}

// ---------- reading ----------

/// How far a change has come, or `None` when its way has not begun.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<Option<Rollout>> {
    ledger.read(|connection| find_on(connection, candidate_id))
}

pub fn find_on(connection: &Connection, candidate_id: &str) -> Result<Option<Rollout>> {
    connection
        .query_row(
            "SELECT r.decided_by, r.decision_sha256, r.level, r.pilot_project_id, r.approved_at, r.shadow_at, r.canary_at, r.promoted_at,
                    u.reason, r.look_json
             FROM rollouts r LEFT JOIN undos u USING (candidate_id) WHERE r.candidate_id = ?1",
            [candidate_id],
            |row| Ok(read(row, candidate_id)),
        )
        .optional()?
        .transpose()
}

pub fn load_on(connection: &Connection, candidate_id: &str) -> Result<Rollout> {
    find_on(connection, candidate_id)?
        .ok_or_else(|| LedgerError::NotFound(format!("the way of {candidate_id}")))
}

/// Everything about the way of one change, for whoever shows it or goes on with it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Story {
    pub candidate_id: String,
    pub artifact_id: String,
    pub artifact_type: String,
    pub status: Status,
    pub reason: Option<String>,
    pub way: Option<Rollout>,
    pub watched: Watched,
    /// The version that comes back when this change is taken back. `None` when the part goes away then, or when the change is not in use.
    pub before_sha256: Option<String>,
    /// The changes that go with this one when it is taken back, the newest first.
    pub later: Vec<String>,
    /// A part of its record does not read. It goes on nowhere, and it can be taken back.
    pub is_damaged: bool,
}

/// Works from the columns of the candidate, so whoever takes a change back sees where it stands also when the rest does not read.
pub fn story_on(connection: &Connection, candidate_id: &str) -> Result<Story> {
    let candidate = candidates::must_have(connection, candidate_id)?;
    let before = before_on(connection, &candidate.artifact_id, candidate_id)?;
    let (before_sha256, later) = before.map_or((None, Vec::new()), |it| (it.sha256, it.later));
    let way = unless_damaged(find_on(connection, candidate_id))?;
    let proposal = unless_damaged(proposals::load(connection, candidate_id))?;
    let word = unless_damaged(gate::latest_on(connection, candidate_id))?;
    let has_begun = matches!(
        candidate.status,
        Status::AwaitingApproval
            | Status::Approved
            | Status::Shadow
            | Status::Canary
            | Status::Promoted
    );
    let way = way.flatten();
    Ok(Story {
        candidate_id: candidate.candidate_id,
        artifact_id: candidate.artifact_id,
        artifact_type: candidate.artifact_type,
        status: candidate.status,
        reason: candidate.reason,
        is_damaged: proposal.is_none() || word.is_none() || (has_begun && way.is_none()),
        way,
        watched: watched_on(connection, candidate_id)?,
        before_sha256,
        later,
    })
}

/// `None` for a record that does not read. Every other failure stays one.
fn unless_damaged<T>(read: Result<T>) -> Result<Option<T>> {
    match read {
        Ok(found) => Ok(Some(found)),
        Err(error) if is_unreadable(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

/// `story_on`, for whoever holds no connection.
pub fn story(ledger: &Ledger, candidate_id: &str) -> Result<Story> {
    ledger.read(|connection| story_on(connection, candidate_id))
}

/// Whether a run could have another version than the live one: a change is in its shadow or its canary, or has come into use, or a switch is
/// not at its end.
pub fn is_any_served(ledger: &Ledger) -> Result<bool> {
    let sql = "SELECT EXISTS (SELECT 1 FROM evolution_candidates WHERE status IN ('shadow', 'canary', 'promoted'))
                   OR EXISTS (SELECT 1 FROM promotion_journal WHERE state NOT IN ('finalized', 'reverted'))";
    ledger.read(|connection| Ok(connection.query_row(sql, [], |row| row.get(0))?))
}

fn read(row: &Row<'_>, candidate_id: &str) -> Result<Rollout> {
    let decided_by: String = row.get(0)?;
    let look: Option<String> = row.get(9)?;
    Ok(Rollout {
        candidate_id: candidate_id.to_owned(),
        decided_by: if decided_by == "automatic" {
            DecidedBy::Automatic
        } else {
            DecidedBy::Owner
        },
        decision_sha256: row.get(1)?,
        level: row.get(2)?,
        pilot_project_id: row.get(3)?,
        approved_at: row.get(4)?,
        shadow_at: row.get(5)?,
        canary_at: row.get(6)?,
        promoted_at: row.get(7)?,
        undo_reason: written(row, 8)?,
        // A look that does not read counts as none. No step forward goes without one, and the next look writes it anew.
        look: look.and_then(|text| from_stored(&text).ok()),
    })
}

/// Whether the newest word about this version of a part is a no: its change was refused or taken back.
pub fn was_taken_back_on(connection: &Connection, artifact_id: &str, sha256: &str) -> Result<bool> {
    let sql = "SELECT status IN ('rejected', 'rolled_back', 'undecided') FROM evolution_candidates
               WHERE artifact_id = ?1 AND candidate_sha256 = ?2 ORDER BY rowid DESC LIMIT 1";
    let said = connection.query_row(sql, [artifact_id, sha256], |row| row.get(0));
    Ok(said.optional()?.unwrap_or(false))
}

/// The moment so many days ago.
#[must_use]
pub fn days_ago(ledger: &Ledger, days: i64) -> String {
    utc_text(ledger.now_ms().saturating_sub(days.saturating_mul(DAY_MS)))
}
