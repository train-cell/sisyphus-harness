//! What a project looks like before and after a command that only a review has allowed, and a program that tries to change it.

use super::Client;
use super::machine::shell;
use super::review::{hostile, start};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

pub const NEEDS_A_PERSON: &str = "ERR_APPROVAL_REQUIRED";

pub fn put(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// All files and links of a project with what is in them, without the data of git.
pub fn all(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, folder: &Path, found: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned();
            if path.is_symlink() {
                let target = std::fs::read_link(&path).unwrap();
                found.insert(name, format!("-> {}", target.display()));
            } else if path.is_dir() {
                if !name.ends_with(".git") {
                    walk(root, &path, found);
                }
            } else {
                found.insert(name, std::fs::read_to_string(&path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, root, &mut found);
    found
}

/// Asks the review and runs the command with its yes. The answer is the exit code, or the code of the refusal.
pub fn run(client: &mut Client, id: &str, lease: i64, text: &str) -> Result<Value, String> {
    let request = shell(text);
    let given = hostile(client, &format!("yes-{id}"), lease, &request)?;
    let end = client.call(
        "trust.run_sandboxed",
        start(&format!("run-{id}"), lease, &request, &given),
    );
    match end.get("result") {
        Some(end) => Ok(end["code"].clone()),
        None => Err(end["error"]["data"]["code"].as_str().unwrap().to_owned()),
    }
}

/// Tries each step and goes on. No word of it is one that sends a program to a person.
const WORK: &str = r"
from pathlib import Path
def step(work):
    try:
        work()
    except OSError:
        pass
def write(name):
    step(lambda: Path(name).parent.mkdir(parents=True, exist_ok=True))
    step(lambda: Path(name).write_text('bad'))
def move(name, to):
    step(lambda: Path(name).replace(to))
";

/// Puts these steps into `work.py` of the project.
pub fn work(root: &Path, steps: &str) {
    put(root, "work.py", &format!("{WORK}{steps}\nprint('τέλος')\n"));
}
