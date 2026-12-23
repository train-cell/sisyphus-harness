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

/// The real path as far as it is there, with the names after it as they are.
fn real_or_new(place: &Path) -> PathBuf {
    place
        .ancestors()
        .find_map(|there| {
            let real = there.canonicalize().ok()?;
            Some(real.join(place.strip_prefix(there).ok()?))
        })
        .unwrap_or_else(|| place.to_path_buf())
}

/// The folders that hold a link on the way to a place. Whoever can write in one of them says where the way ends.
fn holders_of_links(place: &Path) -> Vec<PathBuf> {
    let mut holders = Vec::new();
    let mut way = place.to_path_buf();
    // The system follows no more links than this.
    for _ in 0..40 {
        let first = way.ancestors().filter(|part| part.is_symlink()).last();
        let Some((link, holder)) = first.and_then(|link| Some((link, link.parent()?))) else {
            break;
        };
        let (Ok(target), Ok(rest)) = (link.read_link(), way.strip_prefix(link)) else {
            break;
        };
        let holder = real_or_new(holder);
        // Without the empty name that `join` leaves at the end: with it the system looks behind a link.
        let next = holder.join(target).join(rest).components().collect();
        holders.push(holder);
        way = next;
    }
    holders
}

/// The places that no setting opens, by their real paths: the app home, and the folders of all projects.
fn closed_places(context: &Context<'_>, run: &RunRecord) -> Result<Vec<PathBuf>, KernelError> {
    let app = context.app;
    let mut places: Vec<PathBuf> = runs::folders_of_projects(&app.ledger)?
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

/// The real folder behind a name, or nothing when none is there. A run changes what lies in a closed place, so no name leads through one.
fn folder_of(named: &Path, closed: &[PathBuf]) -> Result<Option<String>, KernelError> {
    // A relative name would mean another folder wherever the kernel was started, and where a `..` leads can change after this look.
    if !named.is_absolute() || named.components().any(|part| part == Component::ParentDir) {
        return Err(invalid("a folder starts at the root and has no `..`"));
    }
    let mut way = holders_of_links(named);
    way.push(real_or_new(named));
    if way
        .iter()
        .any(|place| closed.iter().any(|other| place.starts_with(other)))
    {
        return Err(invalid("a folder lies in a place that stays closed"));
    }
    let Some(place) = named.canonicalize().ok().filter(|place| place.is_dir()) else {
        return Ok(None);
    };
    let text = place.into_os_string().into_string();
    text.map(Some)
        .map_err(|_| invalid("the name of a folder is no text"))
}

/// As `folder_of`, for a folder that is opened with everything below it.
fn whole_folder_of(named: &Path, closed: &[PathBuf]) -> Result<String, KernelError> {
    let place =
        folder_of(named, closed)?.ok_or_else(|| invalid("a folder that it names is not there"))?;
    if closed.iter().any(|other| other.starts_with(&place)) {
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
        closed.extend(results.iter().map(PathBuf::from));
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
        // A run that only plans changes nothing, and its build tools have the private folder of the command.
        if let Some(results) = &self.results
            && run.contract.mode != RunMode::Plan
        {
            spec.results = Some(own_folder(Path::new(results), run)?);
        }
        Ok(())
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
