//! Proposals: a candidate together with the trial that the limits have admitted for it, its change contract, its costs and the exact models
//! that wrote a part of it (plan §10.1 steps 3, 4 and 11, §10.6, J3). All of it is written in one transaction, or nothing. What was
//! rejected stays with its reason, so the same change is known when it comes again. Pages of them stand in `pages.rs`.

use crate::budget;
use crate::codec::{check_contract, check_id, check_word, from_stored, text_of, to_json, written};
use crate::error::{LedgerError, Result, is_unreadable};
use crate::evolution::accounts;
use crate::evolution::brake::{self, Outcome};
use crate::evolution::candidates::{
    self, CandidateRecord, CandidateStatus, Columns, Evidence, Mode, NewCandidate,
};
use crate::evolution::cases;
use crate::evolution::contracts::{self, ChangeContract, says_something};
use crate::evolution::economics::{self, Economics};
use crate::evolution::gate;
use crate::ledger::Ledger;
use crate::runs::{self, is_terminal};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// The longest reason of a rejection, in letters. The contract `IdeaCard` allows as much.
const LONGEST_REASON: usize = 1000;
/// More models than this have not written one small change.
const MOST_AUTHORS: usize = 16;

/// One exact model that wrote a part of a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Author {
    pub provider_id: String,
    pub model_id: String,
    pub version: String,
    #[serde(default)]
    pub quantization: Option<String>,
}

/// A proposal to write down.
#[derive(Debug, Clone, PartialEq)]
pub struct NewProposal {
    pub trial_id: String,
    pub candidate: NewCandidate,
    /// The digest of the new content by which the same change is known again.
    pub change_key: String,
    /// Empty when no model wrote any of it.
    pub authors: Vec<Author>,
    pub contract: ChangeContract,
    pub economics: Economics,
}

/// A proposal as it stands now.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Proposal {
    pub candidate: CandidateRecord,
    pub contract: ChangeContract,
    pub economics: Economics,
    pub trial_id: String,
    pub change_key: String,
    pub authors: Vec<Author>,
    /// Why it was rejected, or why nobody could decide.
    pub reason: Option<String>,
    /// Its trial was over before the last word of the gate. The same change may come again.
    pub is_untried: bool,
}

/// A candidate that has ended for good.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Ended {
    pub candidate_id: String,
    pub status: CandidateStatus,
    pub reason: String,
}

fn rule(path: &str, message: impl Into<String>) -> LedgerError {
    LedgerError::ContractRule {
        path: path.into(),
        message: message.into(),
    }
}

/// Writes a proposal in the transaction of a command.
pub fn propose_in(ledger: &Ledger, tx: &Transaction<'_>, new: &NewProposal) -> Result<Proposal> {
    check_fixes(new)?;
    let run_id = check_trial(tx, new)?;
    check_costs(tx, new, &run_id)?;
    check_authors(tx, new, &run_id)?;
    check_known(tx, new)?;
    check_open(tx, &new.candidate.artifact_id, "")?;
    let made = candidates::propose_in(ledger, tx, &new.candidate)?;
    tx.execute(
        "UPDATE evolution_candidates SET trial_id = ?2, change_key = ?3, authors_json = ?4 WHERE candidate_id = ?1",
        params![
            made.candidate_id,
            new.trial_id,
            new.change_key,
            to_json(&new.authors)?.to_string()
        ],
    )?;
    contracts::write_in(tx, &new.contract)?;
    let (case, part) = (&new.candidate.cluster_id, &new.candidate.artifact_id);
    let known = cases::exemption_on(tx, case, part)?;
    let economics = Economics {
        exempt_reason: known.map(str::to_owned),
        ..new.economics.clone()
    };
    economics::set_in(tx, &economics)?;
    load(tx, &made.candidate_id)
}

/// A change names what it should put right (plan §10.1), or nobody can compare it with what came of it. Only the removal of a part that
/// nobody uses puts nothing right.
fn check_fixes(new: &NewProposal) -> Result<()> {
    if new.contract.expected_fixes.is_empty() && new.candidate.mode != Mode::HomeostasisPrune {
        return Err(rule(
            "/contract/expected_fixes",
            "the change names no task that it should put right",
        ));
    }
    Ok(())
}

/// What a change has saved is worked out by the kernel when it was in use (plan §10.5, M4.7), so nobody states it here. What its trial costs is at
/// least what was used for it already; what is set aside is only the most that it can cost. The expected saving stays a claim of the engine. Why
/// a change need not pay for itself comes from the case that the ledger knows (`cases`), whatever the engine says.
fn check_costs(tx: &Transaction<'_>, new: &NewProposal, run_id: &str) -> Result<()> {
    let told = &new.economics;
    // Also the reason that is not taken over from here has to be one of the words that there are.
    check_contract("EvolutionEconomics", &to_json(told)?)?;
    if told.candidate_id != new.contract.candidate_id {
        return Err(rule(
            "/economics/candidate_id",
            "these are the costs of another candidate",
        ));
    }
    let is_measured = told.measured_saving_30d_usd.is_some()
        || told.measured_saving_30d_tokens.is_some()
        || told.measured_saving_30d_minutes.is_some();
    if is_measured {
        return Err(rule(
            "/economics",
            "nobody has measured a saving before the change was in use",
        ));
    }
    let used = accounts::used_in(tx, run_id)?;
    let tokens = used.tokens;
    if told.trial_cost_tokens.is_some_and(|told| told < tokens) {
        return Err(rule(
            "/economics/trial_cost_tokens",
            format!("{tokens} tokens were used for this trial already"),
        ));
    }
    let dollars = used.cost_usd;
    if told
        .trial_cost_usd
        .is_some_and(|told| budget::cost_is_over(told, dollars))
    {
        return Err(rule(
            "/economics/trial_cost_usd",
            format!("{dollars} dollars were used for this trial already"),
        ));
    }
    Ok(())
}

/// The trial was admitted for this case, this artifact and this kind of change, and the run that asked for it still goes on. The answer is
/// that run.
fn check_trial(tx: &Transaction<'_>, new: &NewProposal) -> Result<String> {
    let found: Option<(String, String, String, String)> = tx
        .query_row(
            "SELECT cluster_id, artifact_id, part, run_id FROM trials WHERE trial_id = ?1",
            [&new.trial_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let (cluster_id, artifact_id, part, run_id) =
        found.ok_or_else(|| LedgerError::NotFound(format!("trial {}", new.trial_id)))?;
    let wanted = match new.candidate.mode {
        Mode::OrganicGrowth => "growth",
        Mode::RepairOptimize | Mode::HomeostasisPrune => "evolution",
    };
    let is_for_this = cluster_id.eq_ignore_ascii_case(&new.candidate.cluster_id)
        && artifact_id.eq_ignore_ascii_case(&new.candidate.artifact_id)
        && part == wanted;
    if !is_for_this {
        return Err(rule(
            "/trial_id",
            "the trial was admitted for another case, artifact or kind of change",
        ));
    }
    let state = runs::load(tx, &run_id)?.state;
    if is_terminal(state) {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&state)?,
            to: "proposed".into(),
        });
    }
    Ok(run_id)
}

/// Every model that was asked in the run of the trial, or in one below it, is named as an author. Whoever leaves one out is refused.
fn check_authors(tx: &Transaction<'_>, new: &NewProposal, run_id: &str) -> Result<()> {
    let authors = &new.authors;
    if authors.len() > MOST_AUTHORS {
        return Err(rule("/authors", format!("at most {MOST_AUTHORS} models")));
    }
    for (at, author) in authors.iter().enumerate() {
        check_id("/authors/provider_id", &author.provider_id)?;
        check_word("ModelId", "/authors/model_id", &author.model_id)?;
        if authors[..at].contains(author) {
            return Err(rule("/authors", "the same model stands there twice"));
        }
    }
    let mut statement = tx.prepare(
        "WITH RECURSIVE below(run_id) AS (
             SELECT ?1 UNION SELECT r.run_id FROM runs r JOIN below b ON r.parent_run_id = b.run_id)
         SELECT DISTINCT e.provider_id, e.model_id FROM budget_entries e JOIN below USING (run_id)
         WHERE e.model_id IS NOT NULL AND e.kind != 'refunded' ORDER BY 1, 2",
    )?;
    let asked = statement.query_map([run_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for one in asked {
        let (provider_id, model_id) = one?;
        let is_named = authors
            .iter()
            .any(|author| author.provider_id == provider_id && author.model_id == model_id);
        if !is_named {
            return Err(rule(
                "/authors",
                format!(
                    "the model {model_id} of {provider_id} was asked in this trial and is not named"
                ),
            ));
        }
    }
    Ok(())
}

/// The same content was tried before and did not stay. For a new part it does not matter under which name, and then it must not be tried
/// under two names at once either. What nobody has tried to the end may come again.
fn check_known(tx: &Transaction<'_>, new: &NewProposal) -> Result<()> {
    let known: Option<(String, String, Option<String>)> = tx
        .query_row(
            "SELECT candidate_id, status, reason FROM evolution_candidates
             WHERE change_key = ?2 AND (?3 OR artifact_id = ?1 COLLATE NOCASE)
               AND (status IN ('rejected', 'rolled_back', 'undecided') AND is_untried = 0
                    OR artifact_id != ?1 COLLATE NOCASE
                       AND status IN ('staged', 'evaluating', 'shadow', 'canary', 'awaiting_approval', 'approved'))
             ORDER BY updated_at DESC LIMIT 1",
            params![
                new.candidate.artifact_id,
                new.change_key,
                new.candidate.mode == Mode::OrganicGrowth
            ],
            |row| Ok((row.get(0)?, row.get(1)?, written(row, 2)?)),
        )
        .optional()?;
    let Some((candidate_id, status, reason)) = known else {
        return Ok(());
    };
    let why = reason.unwrap_or_else(|| "no reason was written down".into());
    Err(LedgerError::Refused {
        code: "ERR_CHANGE_KNOWN",
        rpc: -32002,
        message: format!("this change is {candidate_id}, which is {status}: {why}"),
    })
}

/// The change of an artifact that has not ended yet: its candidate and its state. There is one at most.
pub fn open_change(ledger: &Ledger, artifact_id: &str) -> Result<Option<(String, String)>> {
    ledger.read(|connection| open_beside(connection, artifact_id, ""))
}

/// The same without `own`.
fn open_beside(
    connection: &Connection,
    artifact_id: &str,
    own: &str,
) -> Result<Option<(String, String)>> {
    let open = connection
        .query_row(
            "SELECT candidate_id, status FROM evolution_candidates WHERE artifact_id = ?1 COLLATE NOCASE AND candidate_id != ?2
               AND status IN ('staged', 'evaluating', 'shadow', 'canary', 'awaiting_approval', 'approved')",
            [artifact_id, own],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(open)
}

/// One artifact has one open change. `own` is the candidate that wants to be it.
pub(super) fn check_open(connection: &Connection, artifact_id: &str, own: &str) -> Result<()> {
    open_beside(connection, artifact_id, own)?.map_or(Ok(()), |(candidate_id, _)| {
        Err(LedgerError::Refused {
            code: "ERR_CANDIDATE_OPEN",
            rpc: -32002,
            message: format!("{candidate_id} is an open change of this artifact"),
        })
    })
}

/// Rejects a candidate for good, with the reason that whoever proposes the same again will read. One that nobody can read any more is
/// rejected too, or its artifact would be closed for ever. The no of a person is a failure of the change, and so is every no after the gate
/// has accepted it: from there on something has spoken against it. When the engine gives up on one before, because it cannot pay for the trial
/// for example, that says nothing about who wrote it.
pub fn reject_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    reason: &str,
    is_the_owner: bool,
) -> Result<Ended> {
    check_reason(reason)?;
    let to = CandidateStatus::Rejected;
    let word = word_of_the_gate(tx, candidate_id)?;
    let before = end_anyway(ledger, tx, candidate_id, to, reason)?;
    if is_the_owner || word != Word::NoAccept {
        brake::note_in(ledger, tx, &before, Outcome::Failed)?;
    }
    Ok(ended(candidate_id, to, reason))
}

/// What the newest word of the gate is for whoever ends a change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Word {
    Accept,
    /// It has said something else, or nothing at all.
    NoAccept,
    Unreadable,
}

fn word_of_the_gate(connection: &Connection, candidate_id: &str) -> Result<Word> {
    match gate::latest_on(connection, candidate_id) {
        Err(error) if is_unreadable(&error) => Ok(Word::Unreadable),
        Err(error) => Err(error),
        Ok(Some(said)) if said["decision"] == "accept" => Ok(Word::Accept),
        Ok(_) => Ok(Word::NoAccept),
    }
}

fn ended(candidate_id: &str, status: CandidateStatus, reason: &str) -> Ended {
    Ended {
        candidate_id: candidate_id.to_owned(),
        status,
        reason: reason.to_owned(),
    }
}

/// The run in which a change was made.
pub fn run_of(connection: &Connection, candidate_id: &str) -> Result<String> {
    let sql = "SELECT t.run_id FROM evolution_candidates c JOIN trials t USING (trial_id) WHERE c.candidate_id = ?1";
    let found = connection.query_row(sql, [candidate_id], |row| row.get(0));
    found
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("the trial of {candidate_id}")))
}

/// Reads one proposal.
pub fn get(ledger: &Ledger, candidate_id: &str) -> Result<Proposal> {
    ledger.read(|connection| load(connection, candidate_id))
}

/// Makes room for the next change of the artifact when the trial of this one is over for a reason that is not about it: its time is over,
/// or the judge has changed in the meantime. It stays undecided. The same change may come again when its new version has never run. After
/// that somebody can know the numbers, and only the gate says whether the world has changed.
pub fn lapse_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    reason: &str,
) -> Result<Ended> {
    check_reason(reason)?;
    let has_begun = || -> Result<bool> {
        let status = candidates::must_have(tx, candidate_id)?.status;
        Ok(!matches!(
            status,
            CandidateStatus::Staged | CandidateStatus::Evaluating
        ))
    };
    let is_accepted = match word_of_the_gate(tx, candidate_id)? {
        Word::Accept => true,
        Word::NoAccept => false,
        // Nobody works with it before its way has begun, so a damaged word keeps no part closed.
        Word::Unreadable => has_begun()?,
    };
    if is_accepted {
        return Err(rule("/is_untried", "the gate has accepted this change"));
    }
    let to = CandidateStatus::Undecided;
    end_anyway(ledger, tx, candidate_id, to, reason)?;
    may_come_again(tx, candidate_id)?;
    Ok(ended(candidate_id, to, reason))
}

/// The new version has begun to run in the trial of this candidate. The runs that show what is usual have only the old one.
fn has_run(tx: &Transaction<'_>, candidate_id: &str) -> Result<bool> {
    let sql = "SELECT EXISTS (SELECT 1 FROM arena_runs JOIN experiments USING (experiment_id)
                              WHERE candidate_id = ?1 AND purpose = 'candidate')";
    Ok(tx.query_row(sql, [candidate_id], |row| row.get(0))?)
}

/// The reason of a candidate that has ended does not stand in the way of the same change, as long as nobody can know anything about it.
/// This is the only way back, whoever has ended it: once its new version has run there is no second try.
pub(super) fn may_come_again(tx: &Transaction<'_>, candidate_id: &str) -> Result<()> {
    if has_run(tx, candidate_id)? {
        return Ok(());
    }
    tx.execute(
        "UPDATE evolution_candidates SET is_untried = 1 WHERE candidate_id = ?1",
        [candidate_id],
    )?;
    Ok(())
}

pub fn check_reason(reason: &str) -> Result<()> {
    if !says_something(reason) || reason.chars().count() > LONGEST_REASON {
        return Err(rule(
            "/reason",
            format!("a reason has between 1 and {LONGEST_REASON} letters"),
        ));
    }
    Ok(())
}

/// Ends a candidate with this reason, also one in whose row something does not read. The answer is what it was before.
pub(super) fn end_anyway(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    to: CandidateStatus,
    reason: &str,
) -> Result<Columns> {
    let before = candidates::end_in(ledger, tx, candidate_id, to)?;
    keep_reason(tx, candidate_id, reason)?;
    Ok(before)
}

/// Moves a candidate to where it stays, with the reason and with what speaks for it.
pub(super) fn end_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    candidate_id: &str,
    to: CandidateStatus,
    reason: &str,
    evidence: &Evidence,
) -> Result<()> {
    candidates::move_to_in(ledger, tx, candidate_id, to, evidence)?;
    keep_reason(tx, candidate_id, reason)
}

pub(super) fn keep_reason(tx: &Transaction<'_>, candidate_id: &str, reason: &str) -> Result<()> {
    tx.execute(
        "UPDATE evolution_candidates SET reason = ?2, is_untried = 0 WHERE candidate_id = ?1",
        [candidate_id, reason],
    )?;
    Ok(())
}

/// One proposal with everything that belongs to it.
pub fn load(connection: &Connection, candidate_id: &str) -> Result<Proposal> {
    let candidate = candidates::load(connection, candidate_id)?;
    let missing = |what: &str| LedgerError::Corrupt(format!("{candidate_id} has no {what}"));
    let (trial_id, change_key, authors, reason, is_untried): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        bool,
    ) = connection.query_row(
        "SELECT trial_id, change_key, authors_json, reason, is_untried FROM evolution_candidates WHERE candidate_id = ?1",
        [candidate_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, written(row, 3)?, row.get(4)?)),
    )?;
    Ok(Proposal {
        candidate,
        contract: contracts::get_on(connection, candidate_id)?,
        economics: economics::get_on(connection, candidate_id)?.ok_or_else(|| missing("costs"))?,
        trial_id: trial_id.ok_or_else(|| missing("trial"))?,
        change_key: change_key.ok_or_else(|| missing("digest of its content"))?,
        authors: from_stored(&authors.ok_or_else(|| missing("authors"))?)?,
        reason,
        is_untried,
    })
}
