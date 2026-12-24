//! What the gate of a change gets from the ledger, and what it has said (plan §10.3, §11.3, H11). Whoever asks for a decision names a
//! candidate and an experiment. The runs, the looks, the authors and the answer of the critic come from here, and nobody can send them.

use super::brake::{self, Outcome};
use super::candidates::{self, CandidateStatus as Status, Evidence};
use super::proposals::{self, Proposal};
use crate::ability::runs::{newest_run_in, told_by};
use crate::arena::{
    self, Allowance, KnownRun, Look, NewExperiment, Split, look_in, registration_on, runs_on,
};
use crate::codec::{canonical, check_contract, digest, parse_stored};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::measured::unreadable;
use crate::migrate::sha256_hex;
use crate::runs::{is_terminal, load as load_run};
use crate::sessions;
use harness_protocol::contracts_generated::run_generated::RunState;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::Value;

/// The longest reason that is kept, in letters. The contract `IdeaCard` allows as much.
const LONGEST_REASON: usize = 1000;
/// What a check says when only a person can go on.
const OWNER: &str = "DEFER_OWNER_REVIEW";
/// The checks that compare the two versions.
const COMPARED: [&str; 5] = ["regression", "benefit", "cost", "private", "sealed"];
/// The checks that may still be open when a candidate looks at the private tasks.
const AFTER_PRIVATE: [&str; 6] = [
    "private",
    "sealed",
    "critic",
    "rights",
    "contracts",
    "negative",
];
/// These say that a trial proves nothing, or that the world has changed meanwhile. They say nothing about the change.
const ABOUT_THE_TRIAL: [&str; 11] = [
    "REJECT_ABILITY_LEVEL",
    "REJECT_EVIDENCE_CHANGED",
    "REJECT_LOOK_NOT_COUNTED",
    "REJECT_NOT_DECLARED",
    "REJECT_NOT_REGISTERED",
    "REJECT_NO_WALL",
    "REJECT_REGISTERED_LATE",
    "REJECT_RUN_KEPT_BACK",
    "REJECT_SCORER_CHANGED",
    "REJECT_STALE_BASE",
    "REJECT_TOO_MANY_LOOKS",
];
/// Of these nobody has to be blamed: the world is another one than at the beginning of the trial. The same change may come again. Whoever
/// could get a second try with damaged runs or runs that were kept back would try until the numbers are good by chance.
const OF_THE_WORLD: [&str; 4] = [
    "REJECT_ABILITY_LEVEL",
    "REJECT_NO_WALL",
    "REJECT_SCORER_CHANGED",
    "REJECT_STALE_BASE",
];

/// What the critic was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asked {
    /// The letter of the new version, `A` or `B`.
    pub new_is: String,
    pub question_sha256: String,
    pub runs_before: i64,
}

/// The run in which a critic was asked exactly that.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answered {
    pub run_id: String,
    pub project_id: Option<String>,
    pub provider_id: String,
    pub model_id: String,
    /// `None` when the run does not say it, or when it had more than one.
    pub version: Option<String>,
    pub quantization: Option<String>,
    pub has_ended: bool,
    /// The pieces of its last answer (`evidence://…`), in their order.
    pub last_answer: Vec<String>,
}

/// Everything about a candidate and its experiment, as of one moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Known {
    pub proposal: Proposal,
    pub registration: Option<NewExperiment>,
    pub runs: Vec<KnownRun>,
    pub looks: Vec<Look>,
    pub asked: Option<Asked>,
    pub answered: Option<Answered>,
}

/// Reads what the ledger knows. A candidate that is decided already has no gate any more.
pub fn known(ledger: &Ledger, candidate_id: &str, experiment_id: &str) -> Result<Known> {
    ledger.read(|connection| known_on(connection, candidate_id, experiment_id))
}

/// `known`, for whoever holds a connection.
pub fn known_on(connection: &Connection, candidate_id: &str, experiment_id: &str) -> Result<Known> {
    let proposal = open_on(connection, candidate_id)?;
    let asked = asked_on(connection, candidate_id, experiment_id)?;
    let answered = match &asked {
        Some(asked) => answered_on(connection, asked)?,
        None => None,
    };
    let version = &proposal.candidate.candidate_sha256;
    Ok(Known {
        registration: registration_on(connection, experiment_id)?,
        runs: runs_on(connection, experiment_id)?,
        looks: arena::looks_on(connection, experiment_id, version)?,
        proposal,
        asked,
        answered,
    })
}

/// How an experiment was registered, and its runs. For one that is about no single change.
pub fn experiment(
    ledger: &Ledger,
    experiment_id: &str,
) -> Result<(Option<NewExperiment>, Vec<KnownRun>)> {
    ledger.read(|connection| {
        let registration = registration_on(connection, experiment_id)?;
        Ok((registration, runs_on(connection, experiment_id)?))
    })
}

fn open_on(connection: &Connection, candidate_id: &str) -> Result<Proposal> {
    let proposal = proposals::load(connection, candidate_id)?;
    let status = proposal.candidate.status;
    if matches!(
        status,
        Status::Staged | Status::Evaluating | Status::Undecided
    ) {
        return Ok(proposal);
    }
    Err(LedgerError::InvalidTransition {
        from: crate::codec::text_of(&status)?,
        to: "evaluating".into(),
    })
}

fn asked_on(
    connection: &Connection,
    candidate_id: &str,
    experiment_id: &str,
) -> Result<Option<Asked>> {
    let sql = "SELECT new_is, question_sha256, runs_before FROM critic_questions
               WHERE candidate_id = ?1 AND experiment_id = ?2";
    let found = connection
        .query_row(sql, [candidate_id, experiment_id], |row| {
            Ok(Asked {
                new_is: row.get(0)?,
                question_sha256: row.get(1)?,
                runs_before: row.get(2)?,
            })
        })
        .optional()?;
    Ok(found)
}

/// The first run with exactly this question that came to its end. Without one, the newest that has begun. Nobody names the run, so
/// nobody can ask until an answer pleases them.
fn answered_on(connection: &Connection, asked: &Asked) -> Result<Option<Answered>> {
    let mut statement = connection.prepare(
        "SELECT run_id, json_extract(contract_json, '$.goal') FROM runs WHERE rowid > ?1 ORDER BY rowid",
    )?;
    let rows = statement.query_map([asked.runs_before], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut newest = None;
    for row in rows {
        let (run_id, goal) = row?;
        if sha256_hex(&goal) != asked.question_sha256 {
            continue;
        }
        let run = load_run(connection, &run_id)?;
        let is_answer = run.state == RunState::Succeeded;
        newest = Some(run);
        if is_answer {
            break;
        }
    }
    let Some(run) = newest else { return Ok(None) };
    let session = sessions::load_on(connection, &run.session_id)?;
    let told = told_by(connection, &run.run_id)?;
    let first = told.models.first();
    let is_one = told.models.iter().all(|one| Some(one) == first);
    let word = |value: &Value| value.as_str().map(str::to_owned);
    let (version, quantization) = match first.filter(|_| is_one) {
        Some((version, quantization)) => (word(version), word(quantization)),
        None => (None, None),
    };
    let (provider_id, model_id) = session
        .model_profile
        .split_once('/')
        .unwrap_or(("", &session.model_profile));
    Ok(Some(Answered {
        run_id: run.run_id,
        project_id: session.project_id,
        provider_id: provider_id.to_owned(),
        model_id: model_id.to_owned(),
        version,
        quantization,
        has_ended: is_terminal(run.state),
        last_answer: told.last_answer,
    }))
}

/// Writes down what the critic is asked, and under which letter it sees the new version. A trial has one question: whoever asks again has
/// to ask the same one.
pub fn ask_critic_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    experiment_id: &str,
    new_is: &str,
    question: &str,
) -> Result<()> {
    let question_sha256 = sha256_hex(question);
    let candidate_sha256 = open_on(tx, candidate_id)?.candidate.candidate_sha256;
    if registration_on(tx, experiment_id)?.is_none() {
        return Err(LedgerError::NotFound(format!("experiment {experiment_id}")));
    }
    if let Some(asked) = asked_on(tx, candidate_id, experiment_id)? {
        if asked.new_is == new_is && asked.question_sha256 == question_sha256 {
            return Ok(());
        }
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "INSERT INTO critic_questions (candidate_id, experiment_id, candidate_sha256, new_is, question_sha256, runs_before, asked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            candidate_id,
            experiment_id,
            candidate_sha256,
            new_is,
            question_sha256,
            newest_run_in(tx)?,
            ledger.now()
        ],
    )?;
    Ok(())
}

/// Writes down what the gate has said, and moves the candidate. An accept keeps it where it is, with its evidence: the way into use has
/// more steps. A reject that is about the change ends it. A defer leaves it open as long as somebody still works on it, and `is_last` says
/// that nobody does.
pub fn decide_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    decision: &Value,
    is_last: bool,
) -> Result<Proposal> {
    check_contract("GateDecision", decision)?;
    let id = word(decision, "candidate_id");
    let before = open_on(tx, id)?.candidate;
    let is_same = decision["candidate_sha256"] == before.candidate_sha256.as_str()
        && decision["baseline_sha256"].as_str() == before.baseline_sha256.as_deref()
        && decision["artifact_id"] == before.artifact_id.as_str();
    if !is_same {
        return Err(LedgerError::StaleBase);
    }
    let receipt = digest(decision);
    tx.execute(
        "INSERT INTO gate_decisions (candidate_id, decision_json, decision_sha256, decided_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, canonical(decision), receipt, ledger.now()],
    )?;
    let none = Evidence::default();
    if before.status != Status::Evaluating {
        proposals::check_open(tx, &before.artifact_id, id)?;
        candidates::move_to_in(ledger, tx, id, Status::Evaluating, &none)?;
    }
    let evidence = Evidence {
        eval_receipt_sha256: Some(receipt),
        critic_verdict: critic(decision).map(str::to_owned),
        ..none
    };
    let is_about_the_change = codes(decision, "failed")
        .iter()
        .any(|code| !ABOUT_THE_TRIAL.contains(code));
    let to = match word(decision, "decision") {
        "reject" if is_about_the_change => Status::Rejected,
        "reject" => Status::Undecided,
        "defer" if is_last => Status::Undecided,
        _ => Status::Evaluating,
    };
    if to == Status::Evaluating {
        keep(tx, ledger, id, &evidence)?;
    } else {
        proposals::end_in(ledger, tx, id, to, &reason(decision), &evidence)?;
        if to == Status::Rejected {
            let before = candidates::must_have(tx, id)?;
            brake::note_in(ledger, tx, &before, Outcome::Failed)?;
        }
        let failed = codes(decision, "failed");
        if !failed.is_empty() && failed.iter().all(|code| OF_THE_WORLD.contains(code)) {
            proposals::may_come_again(tx, id)?;
        }
    }
    if to != Status::Evaluating || decision["decision"] == "accept" {
        set_verdict(tx, decision)?;
    }
    proposals::load(tx, id)
}

/// A candidate that goes on has the newest evidence and no reason.
fn keep(tx: &Transaction<'_>, ledger: &Ledger, id: &str, evidence: &Evidence) -> Result<()> {
    tx.execute(
        "UPDATE evolution_candidates SET eval_receipt_sha256 = ?2, critic_verdict = ?3, reason = NULL, is_untried = 0, updated_at = ?4
         WHERE candidate_id = ?1",
        params![
            id,
            evidence.eval_receipt_sha256,
            evidence.critic_verdict,
            ledger.now()
        ],
    )?;
    Ok(())
}

/// What came of the experiment. It says something only about the comparison of the two versions.
fn set_verdict(tx: &Transaction<'_>, decision: &Value) -> Result<()> {
    let experiment = word(decision, "experiment_id");
    let Some(registered) = registration_on(tx, experiment)? else {
        return Ok(());
    };
    if registered
        .verdict
        .is_some_and(|verdict| verdict != "undecided")
    {
        return Ok(());
    }
    let is_worse = checks(decision).any(|check| {
        check["state"] == "failed"
            && COMPARED.contains(&word(check, "check"))
            && !ABOUT_THE_TRIAL.contains(&word(check, "code"))
    });
    let verdict = match word(decision, "decision") {
        "accept" => "better",
        "reject" if is_worse => "worse",
        _ => "undecided",
    };
    arena::set_verdict_in(tx, experiment, verdict)
}

/// The newest word of the gate about a candidate, whole as it was written down.
pub fn latest(ledger: &Ledger, candidate_id: &str) -> Result<Option<Value>> {
    ledger.read(|connection| latest_on(connection, candidate_id))
}

/// `latest`, for whoever holds a connection.
pub fn latest_on(connection: &Connection, candidate_id: &str) -> Result<Option<Value>> {
    let found: Option<(String, String)> = connection
        .query_row(
            "SELECT decision_json, decision_sha256 FROM gate_decisions WHERE candidate_id = ?1
             ORDER BY decision_number DESC LIMIT 1",
            [candidate_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(unreadable)?;
    let Some((text, mark)) = found else {
        return Ok(None);
    };
    let decision = parse_stored(&text)?;
    // SQLite does not notice a wrong bit, and one of them could make a pass.
    let is_whole = digest(&decision) == mark && decision["candidate_id"] == candidate_id;
    if !is_whole {
        return Err(LedgerError::Corrupt(format!(
            "the newest decision about {candidate_id} is damaged"
        )));
    }
    Ok(Some(decision))
}

/// Counts a look of a candidate at unseen tasks. It is allowed only when everything that is cheaper has passed: the private tasks after
/// the open ones, and the sealed ones after everything else.
pub fn look_for_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    experiment_id: &str,
    split: Split,
    suite_sha256: &str,
    allowance: Allowance,
) -> Result<Look> {
    let candidate = open_on(tx, candidate_id)?.candidate;
    let refused = |message: String| LedgerError::Refused {
        code: "ERR_LOOK_TOO_EARLY",
        rpc: -32002,
        message,
    };
    let decision = latest_on(tx, candidate_id)?
        .filter(|decision| {
            decision["experiment_id"] == experiment_id
                && decision["candidate_sha256"] == candidate.candidate_sha256.as_str()
        })
        .ok_or_else(|| refused("the gate has not said anything about this trial".into()))?;
    let is_early = checks(&decision).find(|check| {
        let is_open = check["state"] == "open";
        let may_be_open = match split {
            Split::PrivateValidation => AFTER_PRIVATE.contains(&word(check, "check")),
            Split::SealedConfirmation => check["check"] == "sealed" || check["code"] == OWNER,
        };
        check["state"] == "failed" || (is_open && !may_be_open)
    });
    if let Some(check) = is_early {
        return Err(refused(format!(
            "{} has not passed: {}",
            word(check, "check"),
            word(check, "code")
        )));
    }
    let look = Look {
        experiment_id: experiment_id.to_owned(),
        split,
        candidate_sha256: candidate.candidate_sha256,
        suite_sha256: suite_sha256.to_owned(),
    };
    look_in(ledger, tx, &look, allowance)?;
    Ok(look)
}

pub(super) fn word<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or_default()
}

pub(super) fn checks(decision: &Value) -> impl Iterator<Item = &Value> {
    decision["checks"].as_array().into_iter().flatten()
}

fn codes<'a>(decision: &'a Value, state: &str) -> Vec<&'a str> {
    let found = checks(decision).filter(|check| check["state"] == state);
    found.map(|check| word(check, "code")).collect()
}

fn critic(decision: &Value) -> Option<&'static str> {
    let check = checks(decision).find(|check| check["check"] == "critic")?;
    match word(check, "state") {
        "passed" => Some("approve"),
        "failed" => Some("reject"),
        _ => None,
    }
}

/// Why it did not pass: the first check that failed, or else the first that is open.
fn reason(decision: &Value) -> String {
    let first = |state: &str| checks(decision).find(|check| check["state"] == state);
    let Some(check) = first("failed").or_else(|| first("open")) else {
        return "the gate did not say why".into();
    };
    let whole = format!("{}: {}", word(check, "code"), word(check, "text"));
    whole.chars().take(LONGEST_REASON).collect()
}
