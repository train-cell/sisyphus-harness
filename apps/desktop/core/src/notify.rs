//! Notifications: that a question waits, or that a scheduled job has ended. They never say what stands in it, because whoever stands
//! beside the screen reads them too.
use crate::language::Language;
use serde_json::Value;
use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Notice {
    /// So many questions wait now, and one of them is new.
    Questions(usize),
    JobsEnded(usize),
}

pub fn words(notice: Notice, language: Language) -> String {
    let is_greek = language == Language::El;
    match notice {
        Notice::Questions(1) if is_greek => "Μία ερώτηση σε περιμένει".to_string(),
        Notice::Questions(count) if is_greek => format!("{count} ερωτήσεις σε περιμένουν"),
        Notice::JobsEnded(1) if is_greek => "Μία προγραμματισμένη εργασία τελείωσε".to_string(),
        Notice::JobsEnded(count) if is_greek => {
            format!("{count} προγραμματισμένες εργασίες τελείωσαν")
        }
        Notice::Questions(1) => "One question waits for you".to_string(),
        Notice::Questions(count) => format!("{count} questions wait for you"),
        Notice::JobsEnded(1) => "A scheduled job has ended".to_string(),
        Notice::JobsEnded(count) => format!("{count} scheduled jobs have ended"),
    }
}

/// Who tells the person. The window has the one of the system, and a test has a file.
pub trait Notifier: Send {
    fn tell(&mut self, text: &str) -> Result<(), String>;
}

/// Writes each notice as a line into a file: for the tests and for `--check`, which show nothing to anybody.
pub struct FileNotifier {
    file: PathBuf,
}

impl FileNotifier {
    pub fn new(file: &Path) -> FileNotifier {
        FileNotifier {
            file: file.to_path_buf(),
        }
    }
}

impl Notifier for FileNotifier {
    fn tell(&mut self, text: &str) -> Result<(), String> {
        OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&self.file)
            .and_then(|mut file| writeln!(file, "{text}"))
            .map_err(|error| error.to_string())
    }
}

/// What the menu bar has seen already. The first look is no news, and neither is a look at nothing while the server is silent.
#[derive(Debug, Default)]
pub struct Watch {
    questions: Option<HashSet<String>>,
    ended: Option<HashSet<String>>,
}

const ENDED: [&str; 4] = ["succeeded", "failed", "cancelled", "budget_exhausted"];

impl Watch {
    /// The answer of `GET /approvals`.
    pub fn questions(&mut self, answer: &Value) -> Option<Notice> {
        let listed = answer.get("questions")?.as_array()?;
        let now: HashSet<String> = listed
            .iter()
            .filter_map(|one| one["approval"]["approval_id"].as_str())
            .map(str::to_string)
            .collect();
        news(&mut self.questions, &now).map(|_| Notice::Questions(listed.len()))
    }

    /// The answer of `GET /runs` for the scheduled jobs. A part of a job is no job of its own.
    pub fn jobs(&mut self, answer: &Value) -> Option<Notice> {
        let now: HashSet<String> = answer
            .get("runs")?
            .as_array()?
            .iter()
            .filter(|run| run["origin_id"] == "cron_run" && run["parent_run_id"].is_null())
            .filter(|run| {
                run["state"]
                    .as_str()
                    .is_some_and(|state| ENDED.contains(&state))
            })
            .filter_map(|run| run["run_id"].as_str())
            .map(str::to_string)
            .collect();
        news(&mut self.ended, &now).map(Notice::JobsEnded)
    }
}

/// How many are new. What was seen once stays seen, so that nothing is told twice.
fn news(seen: &mut Option<HashSet<String>>, now: &HashSet<String>) -> Option<usize> {
    let Some(known) = seen else {
        *seen = Some(now.clone());
        return None;
    };
    let fresh = now.difference(known).count();
    known.extend(now.iter().cloned());
    (fresh > 0).then_some(fresh)
}
