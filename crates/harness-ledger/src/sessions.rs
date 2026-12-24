//! Sessions: the conversations that group runs. A fork copies the turn snapshots and entries up to the fork
//! turn, so that the forked branch can be inspected without touching the original (plan Appendix A, "Core
//! Sessions" and "Time-Travel").

use crate::codec::{check_id, enum_of, text_of};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use harness_protocol::contracts_generated::run_generated::{RunMode, SessionStatus, Surface};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// The fields that a new session needs. The session ID is given by the caller, or the ledger makes one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewSession {
    /// The ID, when the caller has one.
    pub session_id: Option<String>,
    /// Where the session started.
    pub surface: Surface,
    /// How the session may act.
    pub mode: RunMode,
    /// The model profile to use.
    pub model_profile: String,
    /// The project, if any.
    pub project_id: Option<String>,
    /// The repository root, if any.
    pub repo_root: Option<String>,
    /// The worktree path, if any.
    pub worktree_path: Option<String>,
    /// The git branch, if any.
    pub git_branch: Option<String>,
}

/// One stored session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionRecord {
    /// The session.
    pub session_id: String,
    /// The session it was forked from.
    pub parent_session_id: Option<String>,
    /// The turn it was forked at.
    pub forked_from_turn: Option<i64>,
    /// The project.
    pub project_id: Option<String>,
    /// The repository root.
    pub repo_root: Option<String>,
    /// The worktree path.
    pub worktree_path: Option<String>,
    /// The git branch.
    pub git_branch: Option<String>,
    /// Where it started.
    pub surface: Surface,
    /// How it may act.
    pub mode: RunMode,
    /// The model profile.
    pub model_profile: String,
    /// Its status.
    pub status: SessionStatus,
    /// When it was created.
    pub created_at: String,
    /// When it last changed.
    pub updated_at: String,
}

/// Creates a session. An ID that already exists is a conflict, never a silent reuse.
pub fn create(ledger: &Ledger, request: &NewSession) -> Result<SessionRecord> {
    ledger.write(|tx| create_in(ledger, tx, request))
}

pub fn create_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    request: &NewSession,
) -> Result<SessionRecord> {
    let now = ledger.now();
    let id = request
        .session_id
        .clone()
        .unwrap_or_else(|| ledger.new_id("session"));
    check_id("/session_id", &id)?;
    if let Some(project) = &request.project_id {
        check_id("/project_id", project)?;
    }
    if session_exists(tx, &id)? {
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "INSERT INTO sessions (session_id, project_id, repo_root, worktree_path, git_branch, surface, mode,
                               model_profile, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9, ?9)",
        params![
            id,
            request.project_id,
            request.repo_root,
            request.worktree_path,
            request.git_branch,
            text_of(&request.surface)?,
            text_of(&request.mode)?,
            request.model_profile,
            now
        ],
    )?;
    load(tx, &id)
}

/// Reads one session.
pub fn get(ledger: &Ledger, session_id: &str) -> Result<SessionRecord> {
    ledger.read(|connection| load_on(connection, session_id))
}

/// Lists sessions, newest change first, optionally for one project. The talk of a helper with its model is left out: a person has begun
/// the task above it, and goes on with that one. A session in which a task has begun is no such talk, whoever works in it later.
pub fn list(ledger: &Ledger, project_id: Option<&str>, limit: u32) -> Result<Vec<SessionRecord>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare(
            "SELECT session_id FROM sessions s
             WHERE (?1 IS NULL OR project_id = ?1)
               AND NOT EXISTS (SELECT 1 FROM runs r JOIN runs above ON r.parent_run_id = above.run_id
                               WHERE r.session_id = s.session_id AND above.session_id <> s.session_id
                                 AND NOT EXISTS (SELECT 1 FROM runs own WHERE own.session_id = s.session_id
                                                                          AND own.parent_run_id IS NULL))
             ORDER BY updated_at DESC, session_id LIMIT ?2",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![project_id, i64::from(limit)], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids.iter().map(|id| load_on(connection, id)).collect()
    })
}

/// Changes the status. An archived session is final.
/// Sets a session's status. `expected` is the status the caller saw: another status now is `ERR_STALE_BASE`.
pub fn set_status(
    ledger: &Ledger,
    session_id: &str,
    to: SessionStatus,
    expected: Option<SessionStatus>,
) -> Result<SessionRecord> {
    ledger.write(|tx| set_status_in(ledger, tx, session_id, to, expected))
}

pub fn set_status_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    session_id: &str,
    to: SessionStatus,
    expected: Option<SessionStatus>,
) -> Result<SessionRecord> {
    let now = ledger.now();
    let current = load(tx, session_id)?;
    if expected.is_some_and(|expected| expected != current.status) {
        return Err(LedgerError::StaleBase);
    }
    if current.status == SessionStatus::Archived {
        return Err(LedgerError::InvalidTransition {
            from: text_of(&current.status)?,
            to: text_of(&to)?,
        });
    }
    tx.execute(
        "UPDATE sessions SET status = ?2, updated_at = ?3 WHERE session_id = ?1",
        params![session_id, text_of(&to)?, now],
    )?;
    load(tx, session_id)
}

/// Forks a session at a turn. The new session gets the entries and the turn snapshots up to that turn, with
/// new IDs. The original is not changed.
pub fn fork(
    ledger: &Ledger,
    source_id: &str,
    at_turn: i64,
    new_id: Option<String>,
) -> Result<SessionRecord> {
    ledger.write(|tx| fork_in(ledger, tx, source_id, at_turn, None, new_id))
}

/// `fork`, in a transaction that the caller holds. With an entry the fork gets the path to it and no other branch.
pub fn fork_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    source_id: &str,
    at_turn: i64,
    at_entry: Option<&str>,
    new_id: Option<String>,
) -> Result<SessionRecord> {
    if at_turn < 0 {
        return Err(LedgerError::ContractRule {
            path: "/at_turn".into(),
            message: "a fork turn is zero or more".into(),
        });
    }
    let now = ledger.now();
    let id = new_id.unwrap_or_else(|| ledger.new_id("session"));
    let source = load(tx, source_id)?;
    check_id("/new_id", &id)?;
    if session_exists(tx, &id)? {
        return Err(LedgerError::CommandConflict);
    }
    tx.execute(
        "INSERT INTO sessions (session_id, parent_session_id, forked_from_turn, project_id, repo_root,
                               worktree_path, git_branch, surface, mode, model_profile, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'active', ?11, ?11)",
        params![
            id,
            source_id,
            at_turn,
            source.project_id,
            source.repo_root,
            source.worktree_path,
            source.git_branch,
            text_of(&source.surface)?,
            text_of(&source.mode)?,
            source.model_profile,
            now
        ],
    )?;
    let entries = match at_entry {
        Some(entry) => crate::entry_tree::path_in(tx, source_id, entry, at_turn)?,
        None => crate::entries::up_to(tx, source_id, at_turn)?,
    };
    crate::entries::copy_into(ledger, tx, entries, &id)?;
    crate::snapshots::copy_up_to(ledger, tx, source_id, &id, at_turn)?;
    load(tx, &id)
}

fn session_exists(tx: &Transaction<'_>, id: &str) -> Result<bool> {
    crate::runs::exists(tx, "sessions", "session_id", id)
}

fn load(tx: &Transaction<'_>, id: &str) -> Result<SessionRecord> {
    load_on(tx, id)
}

pub(crate) fn load_on(connection: &rusqlite::Connection, id: &str) -> Result<SessionRecord> {
    let row = connection
        .query_row(
            "SELECT parent_session_id, forked_from_turn, project_id, repo_root, worktree_path, git_branch,
                    surface, mode, model_profile, status, created_at, updated_at
             FROM sessions WHERE session_id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("session {id}")))?;
    Ok(SessionRecord {
        session_id: id.to_owned(),
        parent_session_id: row.0,
        forked_from_turn: row.1,
        project_id: row.2,
        repo_root: row.3,
        worktree_path: row.4,
        git_branch: row.5,
        surface: enum_of(&row.6)?,
        mode: enum_of(&row.7)?,
        model_profile: row.8,
        status: enum_of(&row.9)?,
        created_at: row.10,
        updated_at: row.11,
    })
}
