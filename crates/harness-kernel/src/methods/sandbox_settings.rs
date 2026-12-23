//! `$APP_HOME/config/sandbox.json`: what the owner opens for every command of a run beside its project. Without the file a command has the
//! programs of the system and nothing else. The file is read for each command, so a change counts at once.
//!
//! It opens no part of the app home, no place with keys and no place of a project, whoever it belongs to. The sandbox checks the places
//! again and refuses the ones that nobody may open.

use super::Context;
use crate::errors::KernelError;
use crate::named_files::ResultsFolder;
use crate::places::{Closed, real_or_new};
use harness_guards::{Fault, Settings};
use harness_ledger::runs::{self, HOME_PROJECT, RunRecord};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::holds_a_home;
use harness_trust::sandbox::{RESULTS, SandboxSpec};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Component, Path, PathBuf};

const NAME: &str = "sandbox.json";
/// Keys of the machine, and a second name for every place on the disk of macOS.
const NEVER: [&str; 2] = ["/Library/Keychains", "/System/Volumes"];

/// The file as the owner wrote it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct Named {
    /// Folders with tools: a command may read them and run the programs in them.
    tools: Vec<PathBuf>,
    /// The folders of `PATH`, in their order. Empty means those of the system.
    path: Vec<PathBuf>,
    /// More variables. The sandbox has the list of the names that it takes.
    environment: BTreeMap<String, String>,
    /// A folder outside of every project. Each project gets one of its own in it, where build tools keep results and caches.
    results: Option<PathBuf>,
}

/// What the file opens now, by the real places. A person who says yes to a command says yes to it with these, so they stand in the
/// question (`Judge::action`), and a name that leads to another place afterwards is a drift.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct SandboxSettings {
    tools: Vec<String>,
    path: Vec<String>,
    environment: BTreeMap<String, String>,
    results: Option<String>,
}

fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

/// The places that no setting opens: the app home, and the folders of all projects.
fn closed_places(context: &Context<'_>, run: &RunRecord) -> Result<Closed, KernelError> {
    let app = context.app;
    let mut closed = Closed::default();
    for folder in runs::folders_of_projects(&app.ledger)? {
        let folder = real_or_new(Path::new(&folder));
        // No run works in a home as a whole (`PathGuard`), and everything that the owner has lies below it.
        if folder.is_absolute() && !holds_a_home(&folder) {
            closed.close(folder);
        }
    }
    for folder in runs::open_folders(&app.ledger)? {
        if !holds_a_home(Path::new(&folder.path)) {
            closed.close_folder(&folder);
        }
    }
    let own = [Path::new(&run.contract.project.root), app.home.root()];
    for place in own.map(real_or_new) {
        closed.close(place);
    }
    for place in NEVER {
        closed.close(PathBuf::from(place));
    }
    Ok(closed)
}

/// The real folder behind a name, or nothing when none is there.
fn folder_of(named: &Path, closed: &Closed) -> Result<Option<String>, KernelError> {
    // A relative name would mean another folder wherever the kernel was started, and a `..` says that the owner means another place than
    // the one that a reader sees.
    if !named.is_absolute() || named.components().any(|part| part == Component::ParentDir) {
        return Err(invalid("a folder starts at the root and has no `..`"));
    }
    let Some(place) = closed.folder(named).map_err(invalid)? else {
        return Ok(None);
    };
    let text = place.into_os_string().into_string();
    text.map(Some)
        .map_err(|_| invalid("the name of a folder is no text"))
}

/// As `folder_of`, for a folder that is opened with everything below it.
fn whole_folder_of(named: &Path, closed: &Closed) -> Result<String, KernelError> {
    let place =
        folder_of(named, closed)?.ok_or_else(|| invalid("a folder that it names is not there"))?;
    if closed.is_below(Path::new(&place)) {
        return Err(invalid("a folder holds a place that stays closed"));
    }
    Ok(place)
}

impl SandboxSettings {
    /// The settings of now for this run, or nothing when there are none. A file that somebody else could have written does not count, and
    /// then no command runs: the owner has said something, and nobody knows what.
    pub fn of(context: &Context<'_>, run: &RunRecord) -> Result<Option<Self>, KernelError> {
        let app = context.app;
        let named: Named = match Settings::new(app.home.root(), NAME).read() {
            Ok(named) => named,
            Err(Fault::Missing) => return Ok(None),
            Err(fault) => return Err(invalid(fault.as_str())),
        };
        if named.environment.contains_key("PATH") {
            return Err(invalid("PATH stands in `path`"));
        }
        // They are kept with an approval and shown to people.
        if app.trust.reveals(&json!(named))? {
            return Err(invalid("a stored secret stands in it"));
        }
        let mut closed = closed_places(context, run)?;
        let results = named
            .results
            .map(|folder| whole_folder_of(&folder, &closed))
            .transpose()?;
        // Beside its own results a command would see those of other projects, and it could write a program there.
        if let Some(results) = &results {
            closed.close(PathBuf::from(results));
        }
        let tools = named
            .tools
            .iter()
            .map(|folder| whole_folder_of(folder, &closed))
            .collect::<Result<_, _>>()?;
        let mut path = Vec::new();
        for folder in &named.path {
            // One that is not there is left out: somebody could make it while the command runs.
            path.extend(folder_of(folder, &closed)?);
        }
        if path.iter().any(|folder| folder.contains(':')) {
            return Err(invalid("a folder of `path` has a colon in its name"));
        }
        // Programs look into the folder where they start when `PATH` is empty.
        if path.is_empty() && !named.path.is_empty() {
            return Err(invalid("no folder of `path` is there"));
        }
        Ok(Some(Self {
            tools,
            path,
            environment: named.environment,
            results,
        }))
    }

    /// Opens for a command of this run what the owner has named.
    pub fn open(&self, run: &RunRecord, spec: &mut SandboxSpec) -> Result<(), KernelError> {
        spec.tools.extend(self.tools.iter().map(PathBuf::from));
        if !self.path.is_empty() {
            spec.environment.insert("PATH".into(), self.path.join(":"));
        }
        spec.environment.extend(self.environment.clone());
        if let Some(own) = self.own_folder(run) {
            let made = std::fs::DirBuilder::new().mode(0o700).create(&own);
            // A link under this name would lead to somebody else's folder.
            let is_folder = own.symlink_metadata().is_ok_and(|found| found.is_dir());
            if made.is_err() && !is_folder {
                return Err(invalid("no folder can be made in `results`"));
            }
            spec.results = Some(own);
        }
        Ok(())
    }

    /// Every folder that is open to a command with these settings beside its project.
    pub fn folders(&self) -> Vec<PathBuf> {
        let all = self.tools.iter().chain(&self.path).chain(&self.results);
        all.map(PathBuf::from).collect()
    }

    /// The folder for the results of this project alone. A project ID may have any letters, and a name of a folder may not. A run that only
    /// plans changes nothing, and its build tools have the private folder of the command.
    fn own_folder(&self, run: &RunRecord) -> Option<PathBuf> {
        let results = self.results.as_deref()?;
        let project = run.project_id.as_deref().unwrap_or(HOME_PROJECT);
        (run.contract.mode != RunMode::Plan)
            .then(|| Path::new(results).join(&canonical_sha256(&json!(project))[..32]))
    }

    /// Where a command of this run finds what earlier commands have built, and the names that it has for that.
    pub fn results_of(&self, run: &RunRecord) -> Option<ResultsFolder> {
        let folder = self.own_folder(run)?;
        let mut variables: BTreeMap<String, PathBuf> = RESULTS
            .iter()
            .map(|(name, place)| ((*name).to_owned(), folder.join(place)))
            .collect();
        let own = self.environment.iter();
        variables.extend(own.map(|(name, value)| (name.clone(), PathBuf::from(value))));
        Some(ResultsFolder { folder, variables })
    }
}
