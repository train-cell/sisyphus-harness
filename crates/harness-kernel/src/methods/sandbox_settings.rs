//! `$APP_HOME/config/sandbox.json`: what the owner opens for every command of a run beside its project. Without the file a command has the
//! programs of the system and nothing else. The file is read for each command, so a change counts at once.
//!
//! It opens no part of the app home, no place with keys and no place of a project, whoever it belongs to. The sandbox checks the places
//! again and refuses the ones that nobody may open.

use super::Context;
use crate::errors::KernelError;
use harness_guards::{Fault, Settings};
use harness_ledger::runs::{self, HOME_PROJECT, RunRecord};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::sandbox::{SandboxSpec, is_private_as_a_whole};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Component, Path, PathBuf};

const NAME: &str = "sandbox.json";
/// Keys of the machine, and a second name for every place on the disk of macOS.
const NEVER: [&str; 2] = ["/Library/Keychains", "/System/Volumes"];

/// A person who says yes to a command says yes to it with these, so they stand in the question (`Judge::action`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub(super) struct SandboxSettings {
    /// Folders with tools: a command may read them and run the programs in them.
    tools: Vec<PathBuf>,
    /// The folders of `PATH`, in their order. Empty means those of the system.
    path: Vec<PathBuf>,
    /// More variables. The sandbox has the list of the names that it takes.
    environment: BTreeMap<String, String>,
    /// A folder outside of every project. Each project gets one of its own in it, where build tools keep results and caches.
    results: Option<PathBuf>,
}

fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

/// The real path of a place that is there.
fn real(place: &Path) -> Option<PathBuf> {
    // A relative name would mean another folder wherever the kernel was started.
    place
        .is_absolute()
        .then(|| place.canonicalize().ok())
        .flatten()
}

/// The real path as far as it is there, with the names after it as they are.
fn real_or_new(place: &Path) -> PathBuf {
    place
        .ancestors()
        .find_map(|there| Some(real(there)?.join(place.strip_prefix(there).ok()?)))
        .unwrap_or_else(|| place.to_path_buf())
}

fn overlaps(one: &Path, other: &Path) -> bool {
    one.starts_with(other) || other.starts_with(one)
}

/// The places that no setting opens, by their real paths: the app home, and the folders of this project and of all others.
fn closed_places(context: &Context<'_>, run: &RunRecord) -> Result<Vec<PathBuf>, KernelError> {
    let app = context.app;
    let project = run.project_id.as_deref().unwrap_or(HOME_PROJECT);
    let others = runs::folders_of_others(&app.ledger, project)?;
    let mut places: Vec<PathBuf> = others
        .iter()
        .map(|folder| real_or_new(Path::new(folder)))
        // No command runs in a home as a whole, and everything that the owner has lies below it.
        .filter(|folder| folder.is_absolute() && !is_private_as_a_whole(folder))
        .collect();
    let own = [Path::new(&run.contract.project.root), app.home.root()];
    places.extend(own.map(real_or_new));
    places.extend(NEVER.map(PathBuf::from));
    Ok(places)
}

impl SandboxSettings {
    /// The settings of now, or nothing when there are none. A file that somebody else could have written does not count, and then no
    /// command runs: the owner has said something, and nobody knows what.
    pub fn of(context: &Context<'_>) -> Result<Option<Self>, KernelError> {
        let app = context.app;
        let settings: Self = match Settings::new(app.home.root(), NAME).read() {
            Ok(settings) => settings,
            Err(Fault::Missing) => return Ok(None),
            Err(fault) => return Err(invalid(fault.as_str())),
        };
        if settings.environment.contains_key("PATH") {
            return Err(invalid("PATH stands in `path`"));
        }
        // They are kept with an approval and shown to people.
        if app.trust.reveals(&json!(settings))? {
            return Err(invalid("a stored secret stands in it"));
        }
        Ok(Some(settings))
    }

    /// Opens for a command of this run what the owner has named.
    pub fn open(
        &self,
        context: &Context<'_>,
        run: &RunRecord,
        spec: &mut SandboxSpec,
    ) -> Result<(), KernelError> {
        let closed = closed_places(context, run)?;
        let is_apart = |place: &Path| !closed.iter().any(|other| overlaps(place, other));
        let results = match &self.results {
            None => None,
            Some(named) => Some(
                real(named)
                    .filter(|place| place.is_dir() && is_apart(place))
                    .ok_or_else(|| {
                        invalid("`results` is no folder, or it lies in a place that stays closed")
                    })?,
            ),
        };
        for named in &self.tools {
            let place = real(named).ok_or_else(|| invalid("a folder of `tools` is not there"))?;
            // Beside its own results a command would see those of other projects.
            let is_free = results.iter().all(|results| !overlaps(&place, results));
            if !(is_free && is_apart(&place)) {
                return Err(invalid(
                    "a folder of `tools` lies in a place that stays closed, or holds one",
                ));
            }
            spec.tools.push(place);
        }
        if !self.path.is_empty() {
            let path = self.search_path(&closed, results.as_deref())?;
            spec.environment.insert("PATH".into(), path);
        }
        spec.environment.extend(self.environment.clone());
        // A run that only plans changes nothing, and its build tools have the private folder of the command.
        if let Some(results) = results.filter(|_| run.contract.mode != RunMode::Plan) {
            spec.results = Some(own_folder(&results, run)?);
        }
        Ok(())
    }

    /// `PATH` as text. A program that a command could have written there would run under the name of another one.
    fn search_path(
        &self,
        closed: &[PathBuf],
        results: Option<&Path>,
    ) -> Result<String, KernelError> {
        let mut folders = Vec::new();
        for named in &self.path {
            // Where a `..` behind a missing folder leads can change after this look.
            let is_plain =
                named.is_absolute() && !named.components().any(|part| part == Component::ParentDir);
            let text = named
                .to_str()
                .filter(|text| is_plain && !text.contains(':'))
                .ok_or_else(|| {
                    invalid("a folder of `path` starts at the root and has no colon and no `..`")
                })?;
            let place = real_or_new(named);
            let mut kept = closed.iter().map(PathBuf::as_path).chain(results);
            if kept.any(|other| place.starts_with(other)) {
                return Err(invalid(
                    "a folder of `path` lies in a place that stays closed",
                ));
            }
            folders.push(text);
        }
        Ok(folders.join(":"))
    }
}

/// The folder for the results of this project alone. A project ID may have any letters, and a name of a folder may not.
fn own_folder(results: &Path, run: &RunRecord) -> Result<PathBuf, KernelError> {
    let project = run.project_id.as_deref().unwrap_or(HOME_PROJECT);
    let own = results.join(&canonical_sha256(&json!(project))[..32]);
    let made = std::fs::DirBuilder::new().mode(0o700).create(&own);
    // A link under this name would lead to somebody else's folder.
    let is_folder = own.symlink_metadata().is_ok_and(|found| found.is_dir());
    if made.is_err() && !is_folder {
        return Err(invalid("no folder can be made in `results`"));
    }
    Ok(own)
}
