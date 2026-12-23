//! The folder that a run works in. Its contract names one, and what a name leads to can change while the run goes on: a link is turned, or
//! another folder takes the name. So the run keeps the folder that was there when it was made (decision 0002, "The folder of a run").

use crate::codec::{canonical, from_stored, to_json};
use crate::error::{LedgerError, Result};
use crate::ledger::Ledger;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// A folder of the disk: its real path, and the numbers by which the system knows it whatever its name is. The numbers are text, because
/// they can be larger than a number of JSON.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Folder {
    pub path: String,
    pub device: String,
    pub inode: String,
}

pub(super) fn keep(tx: &Transaction<'_>, run_id: &str, folder: &Folder) -> Result<()> {
    tx.execute(
        "UPDATE runs SET folder_json = ?2 WHERE run_id = ?1",
        params![run_id, canonical(&to_json(folder)?)],
    )?;
    Ok(())
}

/// The folder of a run, or nothing when none was there as the run was made.
pub fn folder_of(ledger: &Ledger, run_id: &str) -> Result<Option<Folder>> {
    ledger.read(|connection| {
        let stored: Option<Option<String>> = connection
            .query_row(
                "SELECT folder_json FROM runs WHERE run_id = ?1",
                [run_id],
                |row| row.get(0),
            )
            .optional()?;
        stored
            .ok_or_else(|| LedgerError::NotFound(format!("run {run_id}")))?
            .map(|text| from_stored(&text))
            .transpose()
    })
}

/// The folders of the runs that have not ended.
pub fn open_folders(ledger: &Ledger) -> Result<Vec<Folder>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT DISTINCT folder_json FROM runs WHERE folder_json IS NOT NULL AND receipt_json IS NULL",
        )?;
        let stored = statement.query_map([], |row| row.get::<_, String>(0))?;
        stored.map(|text| from_stored(&text?)).collect()
    })
}

/// Every folder that a run or a session has named as the one of its project, and the real ones of the runs.
pub fn folders_of_projects(ledger: &Ledger) -> Result<Vec<String>> {
    ledger.read(|connection| {
        let mut statement = connection.prepare_cached(
            "SELECT json_extract(contract_json, '$.project.root') FROM runs
             UNION SELECT json_extract(folder_json, '$.path') FROM runs WHERE folder_json IS NOT NULL
             UNION SELECT repo_root FROM sessions WHERE repo_root IS NOT NULL
             UNION SELECT worktree_path FROM sessions WHERE worktree_path IS NOT NULL",
        )?;
        let folders = statement.query_map([], |row| row.get(0))?;
        Ok(folders.collect::<rusqlite::Result<_>>()?)
    })
}
