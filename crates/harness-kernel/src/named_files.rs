//! The files that a command names, by their content: those of the project, and those of its folder for results, where every run of the project
//! can write. A yes to `sh x.sh` is a yes to what `x.sh` says now, so an approval binds these files too (plan Appendix B: "any drift
//! requires a new review").
//!
//! It is a reading of the command and not of what it does: a file that a script, a Makefile or a program opens by itself is not named.

use harness_trust::Code;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{CommandLine, Request};
use harness_trust::rules::command::{Folders, Word, read_argv, read_shell};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

/// A person waits for this, so it reads so much and no more. Of what is left the length is bound.
const MOST_BYTES: u64 = 64 << 20;
const MOST_NAMES: usize = 512;
const MOST_SHOWN: usize = 16;

/// The folder for the results of one project.
#[derive(Debug)]
pub struct ResultsFolder {
    pub folder: PathBuf,
    /// The variables of a command that name a place, most of them in this folder.
    pub variables: BTreeMap<String, PathBuf>,
}

/// The SHA-256 of each file by its name: in the project, or the whole path for a file in the folder for results. Under the empty name stands
/// what the kernel could not look at, so that the question does not look complete when it is not.
pub fn of(
    guard: &PathGuard,
    results: Option<&ResultsFolder>,
    request: &Request,
) -> Map<String, Value> {
    let script = match &request.command {
        Some(CommandLine::Shell(text)) => read_shell(text),
        Some(CommandLine::Argv(argv)) => read_argv(argv),
        None => return Map::new(),
    };
    let is_clear = match (&request.command, results) {
        (Some(CommandLine::Shell(text)), Some(results)) => keeps_variables(text, results),
        _ => false,
    };
    let start = Path::new(request.folder.as_deref().unwrap_or("."));
    let mut names = BTreeSet::new();
    let mut unknown = BTreeSet::new();
    for part in &script.parts {
        // After a `cd` that nobody can follow a name is looked for where the command starts.
        let folders = match &part.folders {
            Folders::Known(folders) => folders.clone(),
            Folders::Unknown => vec![".".to_owned()],
        };
        let is_lost = part.folders == Folders::Unknown;
        let redirected = part.files.iter().map(|(_, word)| word);
        for word in part.words.iter().chain(redirected) {
            let named = results.map(|results| spoken(word, results, is_clear));
            let named = named.as_ref().unwrap_or(word);
            for folder in &folders {
                names.extend(places(&start.join(folder), named));
            }
            let is_open = !named.fixed || is_lost && !Path::new(&named.text).is_absolute();
            if results.is_some() && is_open {
                unknown.insert(word.text.clone());
            }
        }
    }
    let in_results = results.and_then(|results| PathGuard::new(&results.folder).ok());
    let mut left = MOST_BYTES;
    let mut found = Map::new();
    for name in names.iter().take(MOST_NAMES) {
        // What is no file of the two places, or is closed for the agent, cannot be bound and cannot be read by the command either.
        let of_project = guard.open_read(name).ok();
        let is_result = of_project.is_none();
        let opened = match (of_project, &in_results) {
            (Some(opened), _) => opened,
            (None, None) => continue,
            // A link of the project can lead there, and its name begins in the project.
            (None, Some(results)) => match results.open_read(&guard.root().join(name)) {
                Ok(opened) => opened,
                Err(error) => {
                    // The sandbox does not look at the second names of a result, so the command could read what the guard refuses.
                    if error.code() == Code::PathHardLink {
                        let why = format!("not bound, {}", error.code().as_str());
                        found.insert(name.to_string_lossy().into_owned(), Value::String(why));
                    }
                    continue;
                }
            },
        };
        let length = opened.file.metadata().map_or(u64::MAX, |meta| meta.len());
        let content = if length <= left {
            left -= length;
            digest(opened.file.take(length.saturating_add(1)))
        } else {
            None
        };
        let content = content.unwrap_or_else(|| format!("not read, {length} bytes"));
        let name = if is_result {
            opened.path.path.to_string_lossy().into_owned()
        } else {
            opened.path.relative
        };
        found.insert(name, Value::String(content));
    }
    let mut left_out = Vec::new();
    if names.len() > MOST_NAMES {
        let more = names.len() - MOST_NAMES;
        left_out.push(format!("{more} more names were not looked at"));
    }
    if !unknown.is_empty() {
        let some: Vec<String> = unknown.into_iter().take(MOST_SHOWN).collect();
        left_out.push(format!(
            "only the shell knows what these names mean, so their files are not bound: {}",
            some.join(" ")
        ));
    }
    if !left_out.is_empty() {
        found.insert(String::new(), Value::String(left_out.join("; ")));
    }
    found
}

/// True when each variable of the command surely has the value that the command starts with. It has not when the text has the name of one
/// without a `$` before it, or anything that could put such a name together. Within single quotes and behind a backslash a `$` is only a sign.
fn keeps_variables(text: &str, results: &ResultsFolder) -> bool {
    let text = text.replace('"', "");
    let is_known = |part: &str| results.variables.contains_key(name_in(part));
    let is_only_read = |name: &String| {
        let mut places = text.match_indices(name.as_str());
        places.all(|(at, _)| text[..at].ends_with('$'))
    };
    !text.contains(['\'', '\\', '`'])
        && text.split('$').skip(1).all(is_known)
        && results.variables.keys().all(is_only_read)
}

/// The name of the variable that this text behind a `$` begins with.
fn name_in(text: &str) -> &str {
    let end = text.find(|sign: char| !(sign.is_alphanumeric() || sign == '_'));
    &text[..end.unwrap_or(text.len())]
}

/// The word with the places that the variables of the command stand for. When nothing else of it is for the shell to say, it is fixed then.
fn spoken(word: &Word, results: &ResultsFolder, is_clear: bool) -> Word {
    if word.fixed || !word.text.contains('$') {
        return word.clone();
    }
    let mut text = String::new();
    let mut parts = word.text.split('$');
    text.push_str(parts.next().unwrap_or_default());
    let mut is_known = true;
    for part in parts {
        let name = name_in(part);
        let place = results.variables.get(name).and_then(|place| place.to_str());
        if let Some(place) = place {
            text.push_str(place);
            text.push_str(&part[name.len()..]);
        } else {
            is_known = false;
            text.push('$');
            text.push_str(part);
        }
    }
    // The reader does not say why a word is not fixed, so a sign of a pattern or of an expansion that is left counts as a reason.
    let is_plain = !text.contains(['*', '?', '[', '{', '`', '~']);
    Word {
        text,
        fixed: is_known && is_plain && is_clear,
        home: word.home,
    }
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

pub(crate) fn digest(mut content: impl Read) -> Option<String> {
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
        let found = of(&guard, None, &Request::parse(request).unwrap());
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
        let found = of(&guard, None, &Request::parse(&shell("sh large")).unwrap());
        let text = format!("not read, {} bytes", MOST_BYTES + 1);
        assert_eq!(found["large"], json!(text));
    }
}
