//! `ledger.session_search` and `ledger.get_entry`: what was said in past conversations (plan §9.1 "Session search", H7).
//! A question stays in one project. Only the owner may look into all of them, and has to say so.

use super::memory::widened;
use super::{Context, decode};
use crate::errors::KernelError;
use crate::session::Principal;
use harness_ledger::entry_search::{self, EntrySearch, Scope};
use harness_ledger::error::LedgerError;
use harness_protocol::contracts_generated::memory_generated::SessionRole;
use harness_protocol::contracts_generated::run_generated::TerminalState;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
struct SearchRequest {
    project_id: Option<String>,
    /// The choice to look into every project. Then `project_id` stays empty.
    #[serde(default)]
    all_projects: bool,
    query: String,
    limit: u32,
    session_id: Option<String>,
    except_session_id: Option<String>,
    /// Only what may go to a model on another computer.
    #[serde(default)]
    may_leave: bool,
    roles: Option<Vec<SessionRole>>,
    git_branch: Option<String>,
    since: Option<String>,
    until: Option<String>,
    outcome: Option<TerminalState>,
    cursor: Option<String>,
    rules: Option<Value>,
}

/// `ledger.session_search`: the places in past conversations that answer a question, a page at a time.
pub fn session_search(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: SearchRequest = decode(params)?;
    let scope = scope(context, request.project_id.as_deref(), request.all_projects)?;
    let words = widened(&request.query, request.rules.as_ref())?;
    let asked = EntrySearch {
        scope,
        session_id: request.session_id.as_deref(),
        except_session: request.except_session_id.as_deref(),
        may_leave: request.may_leave,
        query: &request.query,
        words: &words,
        roles: request.roles.as_deref().unwrap_or_default(),
        git_branch: request.git_branch.as_deref(),
        since: request.since.as_deref(),
        until: request.until.as_deref(),
        outcome: request.outcome,
        limit: request.limit,
        cursor: request.cursor.as_deref(),
    };
    let blobs = &context.app.store.blobs;
    // A hit stays a hit when its text cannot be read. It then has no passage.
    let text = |project: &str, digest: &str| {
        let bytes = blobs.get(digest, project).ok()?;
        String::from_utf8(bytes).ok()
    };
    let redactor = context.app.trust.redactor()?;
    let page = entry_search::search_shown(&context.app.ledger, &asked, text, |text| {
        redactor.same_length(text)
    })?;
    serde_json::to_value(&page).map_err(|_| KernelError::internal())
}

#[derive(Serialize, Deserialize)]
struct EntryRequest {
    entry_id: String,
    project_id: Option<String>,
    #[serde(default)]
    all_projects: bool,
    #[serde(default)]
    may_leave: bool,
}

/// `ledger.get_entry`: one entry with its place. An entry of another project is as unknown as one that never was.
pub fn get_entry(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: EntryRequest = decode(params)?;
    let scope = scope(context, request.project_id.as_deref(), request.all_projects)?;
    let place = entry_search::place(
        &context.app.ledger,
        scope,
        &request.entry_id,
        request.may_leave,
    )?;
    serde_json::to_value(&place).map_err(|_| KernelError::internal())
}

/// Where a caller may look. A program always names one project.
fn scope<'a>(
    context: &Context<'_>,
    project: Option<&'a str>,
    all_projects: bool,
) -> Result<Scope<'a>, KernelError> {
    match project {
        Some(project) if !all_projects => {
            context.check_project_claim(project)?;
            Ok(Scope::Project(project))
        }
        None if all_projects => {
            let is_free = context.caller.project_id.is_none();
            if is_free && matches!(context.principal, Principal::Owner) {
                Ok(Scope::Everything)
            } else {
                Err(KernelError::denied())
            }
        }
        _ => Err(LedgerError::ContractRule {
            path: "/project_id".into(),
            message: "a search names one project or asks for all of them".into(),
        }
        .into()),
    }
}
