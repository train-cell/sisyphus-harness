//! Which program the window starts: the word of the environment, the package file, then the install place of the home.
use harness_protocol::brand::COMMAND;
use serde_json::Value;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

/// The environment word for tests and developers: the brand name, then `_PROGRAM`.
pub const ENV_NAME: &str = "SISYPHUS_PROGRAM";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProgramError {
    EnvUnusable(String),
    BundleUnusable(String),
    NoneFound,
}

#[derive(Debug, Clone, Default)]
pub struct Sources {
    pub env: Option<OsString>,
    pub bundle_json: Option<PathBuf>,
    pub app_home: Option<PathBuf>,
}

/// The first source that names a program decides, and a source that names a program that cannot be used is an error, never a fallback.
pub fn resolve(sources: &Sources) -> Result<PathBuf, ProgramError> {
    if let Some(value) = &sources.env {
        return usable(Path::new(value)).map_err(ProgramError::EnvUnusable);
    }
    if let Some(json) = &sources.bundle_json
        && json.exists()
    {
        return from_package_file(json);
    }
    if let Some(home) = &sources.app_home {
        let candidate = home
            .join("program")
            .join("current")
            .join("bin")
            .join(COMMAND);
        if usable(&candidate).is_ok() {
            return Ok(candidate);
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
