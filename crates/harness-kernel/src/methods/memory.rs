//! Handlers for `memory.*` (plan §9.1, H7 and Appendix B). The vault reads the files and this index decides what may be seen. The
//! words of a question are widened here, between the ledger, which folds them, and the search rules, which know their forms.

use super::records::{default_limit, reply};
use super::{Context, decode, ledger_call, write};
use crate::errors::KernelError;
use crate::session::Principal;
use harness_ledger::error::LedgerError;
use harness_ledger::memory::{self, By, Search, SyncRequest, Word};
use harness_ledger::{Transaction, lists, search_text};
use harness_tokenizer::search::{Rules, RulesError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;
use std::sync::LazyLock;

#[derive(Serialize, Deserialize)]
struct NoteRef {
    note_id: String,
}

/// `memory.get_note`: one note.
pub fn get_note(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let answer = ledger_call(context, params, |ledger, request: NoteRef| {
        memory::get(ledger, &request.note_id)
    })?;
    check_answer(context, params, &answer)?;
    Ok(answer)
}

/// Refuses a note of an answer when the caller said that it works for another project. A note of another project is as unknown as
/// one that never was, also in the answer that is kept for a repeat.
fn check_answer(context: &Context<'_>, params: &Value, note: &Value) -> Result<(), KernelError> {
    match context.caller.project_id.as_deref() {
        Some(claimed) if note["project_id"] != claimed => {
            let note_id = params["note_id"].as_str().unwrap_or_default();
            Err(LedgerError::NotFound(format!("note {note_id}")).into())
        }
        _ => Ok(()),
    }
}

/// The same before a decision, so that nothing is decided and nothing else is told about the note.
fn check_claim(
    context: &Context<'_>,
    tx: &Transaction<'_>,
    note_id: &str,
) -> Result<(), LedgerError> {
    match context.caller.project_id.as_deref() {
        Some(claimed) => memory::check_project(tx, note_id, claimed),
        None => Ok(()),
    }
}

#[derive(Serialize, Deserialize)]
struct NoteSearch {
    project_id: String,
    query: String,
    for_ai: bool,
    limit: u32,
    /// Only these notes, by ID. A search by meaning asks like this.
    among: Option<Vec<String>>,
    /// Other search rules than the ones of the harness (contract `SearchRules`).
    rules: Option<Value>,
}

/// `memory.fts_search`: notes of one project that match a question.
pub fn fts_search(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: NoteSearch = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    let words = widened(&request.query, request.rules.as_ref())?;
    let asked = Search {
        project_id: &request.project_id,
        query: &request.query,
        words: &words,
        for_ai: request.for_ai,
        limit: request.limit,
        among: request.among.as_deref(),
    };
    let redactor = context.app.trust.redactor()?;
    reply(memory::search_shown(
        context.app.ledger.as_ref(),
        &asked,
        &|text| redactor.same_length(text),
    ))
}

/// The rules that come with the harness. They are read once, because reading them takes longer than a search.
static BUILT_IN: LazyLock<Result<Rules, RulesError>> =
    LazyLock::new(|| Rules::built_in(search_text::fold));

/// The words of a question with their other forms, by the rules of the call or by the ones of the harness.
pub(super) fn widened(query: &str, given: Option<&Value>) -> Result<Vec<Word>, LedgerError> {
    let rules = rules(given)?;
    Ok(words_of(query, &rules))
}

/// The words of one text with their other forms.
pub(super) fn words_of(text: &str, rules: &Rules) -> Vec<Word> {
    search_text::words(text)
        .into_iter()
        .map(|text| Word {
            others: rules.others(&text),
            is_filler: rules.is_filler(&text),
            text,
        })
        .collect()
}

/// The search rules of a call, or the ones that come with the harness.
pub(super) fn rules(given: Option<&Value>) -> Result<Cow<'static, Rules>, LedgerError> {
    match given {
        Some(value) => Rules::read(value, search_text::fold)
            .map(Cow::Owned)
            .map_err(|error| LedgerError::ContractRule {
                path: "/rules".into(),
                message: error.to_string(),
            }),
        None => BUILT_IN
            .as_ref()
            .map(Cow::Borrowed)
            .map_err(|error| LedgerError::Internal(error.to_string())),
    }
}

#[derive(Serialize, Deserialize)]
struct ProbationList {
    project_id: String,
    #[serde(default = "default_limit")]
    limit: u32,
    #[serde(default)]
    cursor: Option<String>,
}

/// `memory.list_probation`: the notes of one project that wait for a decision, a page at a time.
pub fn list_probation(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: ProbationList = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    reply(lists::probation(
        context.app.ledger.as_ref(),
        &request.project_id,
        request.limit,
        request.cursor.as_deref(),
    ))
}

#[derive(Serialize, Deserialize)]
struct GraphAsk {
    project_id: String,
    #[serde(default = "most_nodes")]
    limit: u32,
}

const fn most_nodes() -> u32 {
    memory::MOST_NODES
}

/// `memory.graph`: the notes of one project without their texts, with what connects them.
pub fn graph(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: GraphAsk = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    let ledger = context.app.ledger.as_ref();
    reply(memory::graph(ledger, &request.project_id, request.limit))
}

/// `memory.index_sync`: brings the index of one project in line with the files of the vault (system only).
pub fn index_sync(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: SyncRequest = decode(params)?;
    context.check_project_claim(&request.project_id)?;
    let answer = write(
        context,
        "memory.index_sync",
        params,
        |ledger, tx, request: SyncRequest| {
            serde_json::to_value(memory::index_sync_in(ledger, tx, &request)?)
                .map_err(|_| LedgerError::Internal("an index sync does not serialize".into()))
        },
    )?;
    memory::after_sync(context.app.ledger.as_ref(), &request).map_err(KernelError::from)?;
    Ok(answer)
}

#[derive(Serialize, Deserialize)]
struct Approval {
    note_id: String,
    /// The claim that was looked at. Another text needs another look.
    content_sha256: String,
    /// The sessions in which the claim came up, when no person decides.
    sessions: Option<Vec<String>>,
}

#[derive(Serialize)]
struct Approved {
    note: memory::NoteRecord,
    /// Claims that it comes after and that it does not end.
    still_in_force: Vec<String>,
}

/// `memory.approve_probation`: confirms a note. The owner decides alone, and the system needs two independent sessions.
pub fn approve_probation(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let is_owner = matches!(context.principal, Principal::Owner);
    let answer = write(
        context,
        "memory.approve_probation",
        params,
        |ledger, tx, request: Approval| {
            check_claim(context, tx, &request.note_id)?;
            let by = match request.sessions.as_deref() {
                Some(_) if is_owner => {
                    return Err(LedgerError::ContractRule {
                        path: "/sessions".into(),
                        message: "a person decides without naming sessions".into(),
                    });
                }
                Some(sessions) => By::Sessions(sessions),
                None if is_owner => By::Owner,
                None => By::System,
            };
            let note =
                memory::approve_in(ledger, tx, &request.note_id, &request.content_sha256, by)?;
            json_of(Approved {
                still_in_force: memory::still_in_force(ledger, tx, &note)?,
                note,
            })
        },
    )?;
    check_answer(context, params, &answer["note"])?;
    Ok(answer)
}

#[derive(Serialize, Deserialize)]
struct Rejection {
    note_id: String,
    content_sha256: String,
    reason: String,
}

/// `memory.reject_probation`: turns a note down, with the reason.
pub fn reject_probation(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let by = match context.principal {
        Principal::Owner => By::Owner,
        _ => By::System,
    };
    let answer = write(
        context,
        "memory.reject_probation",
        params,
        |ledger, tx, request: Rejection| {
            check_claim(context, tx, &request.note_id)?;
            json_of(memory::reject_in(
                ledger,
                tx,
                &request.note_id,
                &request.content_sha256,
                &request.reason,
                by,
            )?)
        },
    )?;
    check_answer(context, params, &answer)?;
    Ok(answer)
}

fn json_of(answer: impl Serialize) -> Result<Value, LedgerError> {
    serde_json::to_value(answer)
        .map_err(|_| LedgerError::Internal("a note does not serialize".into()))
}
