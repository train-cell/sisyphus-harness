//! The window of the desktop app, its menu in the menu bar and its notifications. Everything that it decides is in `desktop-core`. It has
//! no power of its own: it starts the command `web` of the installed harness as its child, shows its page, and speaks to it as a browser
//! does (docs/guides/DESKTOP.md).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod check;
mod menu;
mod native;
mod shell;
mod window;
mod work;

use desktop_core::lock::{self, LockError};
use harness_protocol::brand;
use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let check = match words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["--check", file] => Some(PathBuf::from(file)),
        // The system itself can give a word to a program that somebody opens. None of them means anything here.
        _ => None,
    };
    let Some(app_home) = app_home() else {
        eprintln!(
            "the folder of {} has to be a whole path from the root",
            brand::NAME
        );
        return ExitCode::from(2);
    };
    let _held = match lock::take(&app_home) {
        Ok(lock) => lock,
        // A check is no wish to see anything.
        Err(LockError::AlreadyRunning) if let Some(file) = &check => {
            return check::refused("another window has this home", file);
        }
        Err(LockError::AlreadyRunning) => {
            return match lock::ask_to_show(&app_home) {
                Ok(()) => ExitCode::SUCCESS,
                Err(_) => ExitCode::from(1),
            };
        }
        Err(LockError::Io(error)) => {
            eprintln!("the folder of {} cannot be used: {error}", brand::NAME);
            return ExitCode::from(1);
        }
    };
    match check {
        Some(file) => check::run(app_home, &file),
        None => shell::run(app_home),
    }
}

/// What `tauri.conf.json` says, with the icon. The macro puts a part of it into the program, so it may stand in one place only.
pub(crate) fn context() -> tauri::Context {
    tauri::generate_context!()
}

/// As every program of the harness finds it: `APP_HOME`, or the folder in the home of the person.
fn app_home() -> Option<PathBuf> {
    match std::env::var_os("APP_HOME").filter(|value| !value.is_empty()) {
        Some(given) => Some(PathBuf::from(given)).filter(|path| path.is_absolute()),
        None => std::env::home_dir().map(|home| home.join(brand::HOME_DIR)),
    }
}
