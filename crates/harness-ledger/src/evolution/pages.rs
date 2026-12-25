//! Pages of proposals, the newest first. A proposal that does not read is trouble of its own artifact only: the page names it, and the others stay.

use super::candidates::CandidateStatus;
use super::proposals::{Proposal, load};
use crate::codec::{text_of, to_json, written};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use crate::lists::check_limit;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// An answer of the kernel has at most 4 MiB. A page ends before that, and the cursor goes on.
const MOST_BYTES: usize = 2 << 20;

/// Which proposals somebody wants to see. An absent member takes all.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Filter {
    #[serde(default)]
    pub artifact_id: Option<String>,
    #[serde(default)]
    pub cluster_id: Option<String>,
    #[serde(default)]
    pub status: Option<CandidateStatus>,
}

/// A proposal that cannot be read: the file is damaged, or another version wrote it. It can only be rejected. Its names, its content and its
/// state are told as they stand in the row, so whoever proposes knows what is taken and what was tried. One that is no text is empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UnreadableProposal {
    pub candidate_id: String,
    pub artifact_id: String,
    pub cluster_id: String,
    pub candidate_sha256: String,
    /// While it is open, no other change of the artifact is taken.
    pub status: String,
    pub problem: String,
}

/// One page. Every proposal of it is in one of the two lists.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProposalPage {
    pub items: Vec<Proposal>,
    pub unreadable: Vec<UnreadableProposal>,
    /// The cursor of the next page.
    pub next_cursor: Option<String>,
}

/// One page of proposals. The cursor is the last candidate of the page before.
pub fn page(
    ledger: &Ledger,
    filter: &Filter,
    limit: u32,
    after: Option<&str>,
) -> Result<ProposalPage> {
    let limit = check_limit(limit)?;
    ledger.read(|connection| {
        let found = found(connection, filter, limit, after)?;
        let mut page = ProposalPage {
            items: Vec::new(),
            unreadable: Vec::new(),
            next_cursor: None,
        };
        let mut bytes = 0;
        let mut last: Option<String> = None;
        for row in found {
            let seen = page.items.len() + page.unreadable.len();
            let read = match load(connection, &row.candidate_id) {
                Ok(proposal) => {
                    bytes += to_json(&proposal)?.to_string().len();
                    Ok(proposal)
                }
                Err(LedgerError::Corrupt(problem) | LedgerError::NotFound(problem)) => Err(problem),
                Err(error) => return Err(error),
            };
            if seen == limit || (bytes > MOST_BYTES && seen > 0) {
                page.next_cursor = last;
                break;
            }
            last = Some(row.candidate_id.clone());
            match read {
                Ok(proposal) => page.items.push(proposal),
                Err(problem) => page.unreadable.push(UnreadableProposal { problem, ..row }),
            }
        }
        Ok(page)
    })
}

/// The candidates of a page as their rows name them, and one more. Nobody has looked for a problem yet.
fn found(
    connection: &Connection,
    filter: &Filter,
    limit: usize,
    after: Option<&str>,
) -> Result<Vec<UnreadableProposal>> {
    let status = filter.status.as_ref().map(text_of).transpose()?;
    let from_time = after.map(|id| time_of(connection, id)).transpose()?;
    let mut statement = connection.prepare(
        "SELECT candidate_id, artifact_id, cluster_id, candidate_sha256, status FROM evolution_candidates
         WHERE trial_id IS NOT NULL
           AND (?1 IS NULL OR artifact_id = ?1 COLLATE NOCASE)
           AND (?2 IS NULL OR cluster_id = ?2 COLLATE NOCASE)
           AND (?3 IS NULL OR status = ?3)
           AND (?4 IS NULL OR (created_at, candidate_id) < (?4, ?5))
         ORDER BY created_at DESC, candidate_id DESC LIMIT ?6",
    )?;
    let given = params![
        filter.artifact_id,
        filter.cluster_id,
        status,
        from_time,
        after,
        i64::try_from(limit + 1).unwrap_or(i64::MAX)
    ];
    let rows = statement.query_map(given, |row| {
        Ok(UnreadableProposal {
            candidate_id: row.get(0)?,
            artifact_id: written(row, 1)?.unwrap_or_default(),
            cluster_id: written(row, 2)?.unwrap_or_default(),
            candidate_sha256: written(row, 3)?.unwrap_or_default(),
            status: row.get(4)?,
            problem: String::new(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn time_of(connection: &Connection, candidate_id: &str) -> Result<String> {
    let found = connection.query_row(
        "SELECT created_at FROM evolution_candidates WHERE candidate_id = ?1",
        [candidate_id],
        |row| row.get(0),
    );
    found
        .optional()?
        .ok_or_else(|| LedgerError::NotFound(format!("candidate {candidate_id}")))
}
