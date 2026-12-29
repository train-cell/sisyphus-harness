//! Which program the window starts: the word of the environment, the package file, the install place of the home, then the formula of Homebrew.
use harness_protocol::brand::COMMAND;
use serde_json::Value;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

/// The environment word for tests and developers.
pub const ENV_NAME: &str = "HARNESS_PROGRAM";

/// Where Homebrew lies: on Apple silicon, and on Intel.
pub const HOMEBREW: [&str; 2] = ["/opt/homebrew", "/usr/local"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProgramError {
    EnvUnusable(String),
    BundleUnusable(String),
    InstalledUnusable(String),
    NoneFound,
}

#[derive(Debug, Clone, Default)]
pub struct Sources {
    pub env: Option<OsString>,
    pub bundle_json: Option<PathBuf>,
    pub app_home: Option<PathBuf>,
    /// The places where Homebrew may lie, the first one first.
    pub homebrew: Vec<PathBuf>,
}

/// The first source that names a program decides, and a source that names a program that cannot be used is an error, never a fallback.
pub fn resolve(sources: &Sources) -> Result<PathBuf, ProgramError> {
    if let Some(value) = &sources.env {
        return usable(Path::new(value)).map_err(ProgramError::EnvUnusable);
    }
    if let Some(json) = &sources.bundle_json
        // A link that leads nowhere is a file that names a program, and a broken one.
        && fs::symlink_metadata(json).is_ok()
    {
        return from_package_file(json);
    }
    if let Some(home) = &sources.app_home {
        let candidate = home
            .join("program")
            .join("current")
            .join("bin")
            .join(COMMAND);
        if fs::symlink_metadata(&candidate).is_ok() {
            return usable(&candidate).map_err(ProgramError::InstalledUnusable);
        }
    }
    for prefix in &sources.homebrew {
        // The folder that Homebrew keeps for this formula. In `bin` beside it a program of somebody else could have the same name.
        let formula = prefix.join("opt").join(COMMAND);
        if fs::symlink_metadata(&formula).is_ok() {
            return usable(&formula.join("bin").join(COMMAND))
                .map_err(ProgramError::InstalledUnusable);
        }
    }
    Err(ProgramError::NoneFound)
}

/// The package file is `{"program": "<absolute path>"}` and nothing else.
fn from_package_file(json: &Path) -> Result<PathBuf, ProgramError> {
    let text = fs::read_to_string(json)
        .map_err(|error| ProgramError::BundleUnusable(error.to_string()))?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| ProgramError::BundleUnusable("it is not JSON".to_string()))?;
    let Some(object) = value.as_object() else {
        return Err(ProgramError::BundleUnusable(
            "it is not an object".to_string(),
        ));
    };
    if object.len() != 1 {
        return Err(ProgramError::BundleUnusable(
            "it names more than the program".to_string(),
        ));
    }
    let Some(program) = object.get("program").and_then(Value::as_str) else {
        return Err(ProgramError::BundleUnusable(
            "it names no program".to_string(),
        ));
    };
    usable(Path::new(program)).map_err(ProgramError::BundleUnusable)
}

/// An absolute path to an executable file. The reason is said in words, for the window's log.
fn usable(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("the path is not absolute".to_string());
    }
    let meta = fs::metadata(path).map_err(|_| "the file is missing".to_string())?;
    if !meta.is_file() {
        return Err("it is not a file".to_string());
    }
    if meta.permissions().mode() & 0o111 == 0 {
        return Err("it is not executable".to_string());
    }
    Ok(path.to_path_buf())
}

/// Where the programs of the person lie. A window that the Finder starts gets only the four folders of the system, and a task could then find
/// neither `git` of a package manager nor `node`. So the lists of the system are read, as each terminal of this computer does it.
pub fn path_for_child(given: Option<&str>, etc: &Path) -> String {
    const OF_THE_FINDER: [&str; 4] = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
    let given: Vec<&str> = given
        .unwrap_or_default()
        .split(':')
        .filter(|folder| !folder.is_empty())
        .collect();
    if given.iter().any(|folder| !OF_THE_FINDER.contains(folder)) {
        return given.join(":");
    }
    let mut files = vec![etc.join("paths")];
    let mut more: Vec<PathBuf> = fs::read_dir(etc.join("paths.d"))
        .map(|found| found.filter_map(Result::ok).map(|one| one.path()).collect())
        .unwrap_or_default();
    more.sort();
    files.extend(more);
    let mut folders: Vec<String> = Vec::new();
    for file in files {
        for line in fs::read_to_string(file).unwrap_or_default().lines() {
            let folder = line.trim();
            if folder.starts_with('/')
                && !folder.contains(':')
                && !folders.iter().any(|one| one == folder)
            {
                folders.push(folder.to_string());
            }
        }
    }
    for folder in OF_THE_FINDER {
        if !folders.iter().any(|one| one == folder) {
            folders.push(folder.to_string());
        }
    }
    folders.join(":")
}
