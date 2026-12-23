//! The files of a project that a command names, by their content. A yes to `sh x.sh` is a yes to what `x.sh` says now, so an approval binds
//! these files too (plan Appendix B: "any drift requires a new review").
//!
//! It is a reading of the command and not of what it does: a file that a script, a Makefile or a program opens by itself is not named.

use harness_trust::paths::PathGuard;
use harness_trust::permission::{CommandLine, Request};
use harness_trust::rules::command::{Folders, Word, read_argv, read_shell};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

/// A person waits for this, so it reads so much and no more. Of what is left the length is bound.
const MOST_BYTES: u64 = 64 << 20;
const MOST_NAMES: usize = 512;

/// The name of each file, in the project, with the SHA-256 of its content.
pub fn of(guard: &PathGuard, request: &Request) -> Map<String, Value> {
    let script = match &request.command {
        Some(CommandLine::Shell(text)) => read_shell(text),
        Some(CommandLine::Argv(argv)) => read_argv(argv),
        None => return Map::new(),
    };
    let start = Path::new(request.folder.as_deref().unwrap_or("."));
    let mut names = BTreeSet::new();
    for part in &script.parts {
        // After a `cd` that nobody can follow a name is looked for where the command starts.
        let folders = match &part.folders {
            Folders::Known(folders) => folders.clone(),
            Folders::Unknown => vec![".".to_owned()],
        };
        let redirected = part.files.iter().map(|(_, word)| word);
        for word in part.words.iter().chain(redirected) {
            for folder in &folders {
                names.extend(places(&start.join(folder), word));
            }
        }
    }
    let mut left = MOST_BYTES;
    let mut found = Map::new();
    for name in names.iter().take(MOST_NAMES) {
        // What is no file of the project, or is closed for the agent, cannot be bound and cannot be read by the command either.
        let Ok(opened) = guard.open_read(name) else {
            continue;
        };
        let length = opened.file.metadata().map_or(u64::MAX, |meta| meta.len());
        let content = if length <= left {
            left -= length;
            digest(opened.file.take(length.saturating_add(1)))
        } else {
            None
        };
        let content = content.unwrap_or_else(|| format!("not read, {length} bytes"));
        found.insert(opened.path.relative, Value::String(content));
    }
    if names.len() > MOST_NAMES {
        found.insert(
            String::new(),
            Value::String(format!(
                "{} more names were not looked at",
                names.len() - MOST_NAMES
            )),
        );
    }
    found
}

/// A word can be a name, or an option with a name behind the sign.
fn places(folder: &Path, word: &Word) -> Vec<PathBuf> {
    let text = word.text.as_str();
    let behind = text.split_once('=').map(|(_, name)| name);
    [Some(text), behind]
        .into_iter()
        .flatten()
        .filter(|name| !name.is_empty())
        .map(|name| folder.join(name))
        .collect()
}

fn digest(mut content: impl Read) -> Option<String> {
    let mut hasher = Sha256::new();
    let mut piece = vec![0; 1 << 16];
    loop {
        match content.read(&mut piece) {
            Ok(0) => break,
            Ok(length) => hasher.update(&piece[..length]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    let bytes = hasher.finalize();
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(root: &Path, request: &Value) -> Vec<String> {
        let guard = PathGuard::new(root).unwrap();
        let found = of(&guard, &Request::parse(request).unwrap());
        assert!(
            found
                .values()
                .all(|value| value.as_str().unwrap().len() == 64)
        );
        found.keys().cloned().collect()
    }

    fn shell(text: &str) -> Value {
        json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}})
    }

    #[test]
    fn a_file_is_found_wherever_the_command_names_it() {
        let place = tempfile::tempdir().unwrap();
        let root = place.path().join("project");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        for name in ["x.sh", "sub/φτιάξε.sh", "a b.py", "conf"] {
            std::fs::write(root.join(name), name).unwrap();
        }
        std::fs::write(place.path().join("outside.sh"), "echo").unwrap();
        for (command, expected) in [
            ("sh x.sh", vec!["x.sh"]),
            ("./x.sh --all", vec!["x.sh"]),
            ("sh < x.sh", vec!["x.sh"]),
            ("cd sub && sh φτιάξε.sh", vec!["sub/φτιάξε.sh"]),
            ("python3 'a b.py'; sh -c 'sh x.sh'", vec!["a b.py", "x.sh"]),
            ("env A=1 nice sh sub/../x.sh", vec!["x.sh"]),
            ("make --file=conf", vec!["conf"]),
            ("sh ../outside.sh", vec![]),
            ("sh sub", vec![]),
            ("sh missing.sh", vec![]),
        ] {
            assert_eq!(names(&root, &shell(command)), expected, "{command}");
        }
        let mut below = shell("sh φτιάξε.sh");
        below["folder"] = json!("sub");
        assert_eq!(names(&root, &below), ["sub/φτιάξε.sh"]);
        let argv = json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": ["sh", "x.sh"]}});
        assert_eq!(names(&root, &argv), ["x.sh"]);
    }

    #[test]
    fn a_link_binds_the_file_behind_it_and_a_large_file_its_length() {
        let place = tempfile::tempdir().unwrap();
        let root = place.path();
        std::fs::write(root.join("real.sh"), "echo 1").unwrap();
        std::os::unix::fs::symlink("real.sh", root.join("link.sh")).unwrap();
        assert_eq!(names(root, &shell("sh link.sh")), ["real.sh"]);
        let large = std::fs::File::create(root.join("large")).unwrap();
        large.set_len(MOST_BYTES + 1).unwrap();
        let guard = PathGuard::new(root).unwrap();
        let found = of(&guard, &Request::parse(&shell("sh large")).unwrap());
        let text = format!("not read, {} bytes", MOST_BYTES + 1);
        assert_eq!(found["large"], json!(text));
    }
}
