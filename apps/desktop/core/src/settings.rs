//! What the person has chosen for the window, in `config/desktop.json` of the home. A file that cannot be read turns nothing on.
use crate::lock::own_folder;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

const MOST_BYTES: u64 = 16 << 10;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// Off until the person has said yes.
    pub notifications: bool,
    /// Whether the menu bar stays when the window is closed. Without it, closing the window is the end of the app.
    pub stays_in_menu_bar: bool,
    /// The folder in which the page begins new work. Without one it only follows what there is.
    pub project: Option<PathBuf>,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings {
            notifications: false,
            stays_in_menu_bar: true,
            project: None,
        }
    }
}

fn file_of(app_home: &Path) -> PathBuf {
    app_home.join("config").join("desktop.json")
}

pub fn read(app_home: &Path) -> Settings {
    let file = file_of(app_home);
    let is_small = fs::metadata(&file).is_ok_and(|meta| meta.is_file() && meta.len() <= MOST_BYTES);
    let text = if is_small {
        fs::read_to_string(&file).ok()
    } else {
        None
    };
    text.and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| parse(&value))
        .unwrap_or_default()
}

fn parse(value: &Value) -> Option<Settings> {
    let object = value.as_object()?;
    let mut found = Settings::default();
    for (name, value) in object {
        match name.as_str() {
            "notifications" => found.notifications = value.as_bool()?,
            "stays_in_menu_bar" => found.stays_in_menu_bar = value.as_bool()?,
            // A folder that has gone since is no fault of the file.
            "project" if value.is_null() => {}
            "project" => {
                let folder = PathBuf::from(value.as_str()?);
                found.project = (folder.is_absolute() && folder.is_dir()).then_some(folder);
            }
            _ => return None,
        }
    }
    Some(found)
}

/// Where the page begins new work: the chosen folder as long as it is there, or the home of the person, which is no project.
pub fn work_folder(chosen: Option<&Path>, person: Option<PathBuf>) -> PathBuf {
    chosen
        .filter(|folder| folder.is_dir())
        .map(Path::to_path_buf)
        .or(person)
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// Written beside the old file and put in its place, so that a crash leaves one of the two whole.
pub fn write(app_home: &Path, settings: &Settings) -> io::Result<()> {
    let file = file_of(app_home);
    let folder = app_home.join("config");
    own_folder(&folder)?;
    let text = json!({
        "notifications": settings.notifications,
        "stays_in_menu_bar": settings.stays_in_menu_bar,
        "project": settings.project,
    });
    let beside = folder.join(format!("desktop.json.{}", std::process::id()));
    // intentionally ignored: what a killed window with the same number has left is not needed, and mostly there is nothing
    let _ = fs::remove_file(&beside);
    let mut new = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&beside)?;
    new.write_all(format!("{text:#}\n").as_bytes())?;
    new.sync_all()?;
    fs::rename(&beside, &file)
}
