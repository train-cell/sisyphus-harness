//! The examiner, a program of its own (plan Appendix J2, "Proof"; decision D15). It makes the exercises from a seed and judges what came
//! back with programs, never with a model.

use crate::ability::Policy;
use crate::app::App;
use crate::errors::{KernelError, short};
use crate::own_program::{Program, Starts};
use crate::places::real_or_new;
use harness_ledger::runs;
use harness_trust::paths::holds_a_home;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

const EXAMINER: Program = Program {
    file: "python/harness_eval/ability/__main__.py",
    starts: Starts::Python("harness_eval.ability"),
    who: "the examiner",
    code: "ERR_ABILITY_UNMEASURED",
};
/// Where the tools of the judges are when the search path of the owner does not name them.
const TOOLS: [&str; 4] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

/// What somebody wants from it.
#[derive(Debug, Clone, Copy)]
pub enum Question {
    /// The kinds of exercises, after it has judged one of each language: whether that works here at all.
    Check,
    Suite,
    Exercise,
    Grade,
}

impl Question {
    const fn name(self) -> &'static str {
        match self {
            Self::Check => "check",
            Self::Suite => "suite",
            Self::Exercise => "exercise",
            Self::Grade => "grade",
        }
    }

    /// Longer than all limits that the judges have for the programs which they start, so that they end those themselves.
    const fn limit(self) -> Duration {
        Duration::from_secs(match self {
            Self::Check | Self::Grade => 900,
            Self::Suite | Self::Exercise => 120,
        })
    }
}

/// Nobody could judge. That says nothing about the model.
pub fn unmeasured(why: &str) -> KernelError {
    EXAMINER.silent(why)
}

/// Asks the examiner of this installation. Its exercises have to be those that the rules of this kernel name.
pub fn ask(
    app: &App,
    policy: &Policy,
    seed: &str,
    question: Question,
    more: Value,
) -> Result<Value, KernelError> {
    let mut asked = more;
    asked["do"] = json!(question.name());
    asked["seed"] = json!(seed);
    let said = EXAMINER.ask(app, &asked, &search_path(app)?, question.limit())?;
    if said["suite"] != json!(policy.suite) {
        return Err(unmeasured(
            "the exercises are not the ones that this kernel knows. Build it again",
        ));
    }
    if let Some(answer) = said.get("ok") {
        return Ok(answer.clone());
    }
    let detail = short(said["detail"].as_str().unwrap_or("it did not say why"));
    Err(unmeasured(&format!(
        "the work could not be judged: {detail}"
    )))
}

/// The search path with which the owner has started the kernel, without the folders of projects: a model that works in one could put a
/// `node` there that finds everything right.
fn search_path(app: &App) -> Result<String, KernelError> {
    let mut closed = vec![real_or_new(app.home.root())];
    for folder in runs::folders_of_projects(&app.ledger)? {
        let folder = real_or_new(Path::new(&folder));
        if folder.is_absolute() && !holds_a_home(&folder) {
            closed.push(folder);
        }
    }
    let given = std::env::var_os("PATH").unwrap_or_default();
    let mut path: Vec<String> = Vec::new();
    for folder in std::env::split_paths(&given).chain(TOOLS.map(PathBuf::from)) {
        // A relative folder means another one wherever a program looks.
        let real = folder.is_absolute().then(|| folder.canonicalize().ok());
        let Some(real) = real.flatten() else { continue };
        let Some(text) = real.to_str() else { continue };
        let is_open = !closed.iter().any(|place| real.starts_with(place));
        if is_open && !text.contains(':') && !path.iter().any(|known| known == text) {
            path.push(text.to_owned());
        }
    }
    Ok(path.join(":"))
}
