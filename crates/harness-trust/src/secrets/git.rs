//! The words in the settings of git that give somebody a right: a token in the address of a remote, a header for a server, a password. Git
//! cannot work without its settings, so a command can read them, and what it prints goes to a model.

use super::Secret;
use crate::sandbox::{git_folders, read_file};
use std::path::{Path, PathBuf};

/// The settings of a repository with thousands of branches are smaller.
const MOST: u64 = 4 << 20;
/// One word before the `@` of an address is the name of a person or a token. No name is so long.
const TOKEN: usize = 20;
/// What the name of a setting has in it whose value is a secret. A name is compared without its `-` and `_`.
const NAMES: [&str; 7] = [
    "token",
    "password",
    "passwd",
    "smtppass",
    "secret",
    "apikey",
    "accesskey",
];
/// Headers that say what somebody wants, and not who it is. Their words stand in many texts.
const PLAIN_HEADERS: [&str; 5] = [
    "accept",
    "accept-encoding",
    "accept-language",
    "content-type",
    "user-agent",
];
/// The folders that are looked at for submodules. A project with more has made them to keep somebody busy.
const MOST_FOLDERS: usize = 4096;

/// What stands in the settings of git that a command in this project can read: its own data, or those that a worktree shares.
#[must_use]
pub fn of_git(root: &Path) -> Vec<Secret> {
    let own = root.join(".git");
    let mut folders = if own.is_dir() {
        vec![own]
    } else {
        git_folders(root).unwrap_or_default()
    };
    // Each worktree of the repository may have settings of its own, and a command can read those of all of them.
    let trees = folders
        .iter()
        .filter_map(|shared| shared.join("worktrees").read_dir().ok());
    let trees: Vec<_> = trees.flatten().flatten().map(|tree| tree.path()).collect();
    folders.extend(trees);
    let folders = with_submodules(folders);
    let mut found = Vec::new();
    for file in folders
        .iter()
        .flat_map(|folder| ["config", "config.worktree"].map(|name| folder.join(name)))
    {
        // What cannot be read here a command cannot read either.
        let bytes = read_file(&file, MOST).unwrap_or_default();
        for line in String::from_utf8_lossy(&bytes).lines() {
            found.extend(words_of(line));
        }
    }
    // A word that is no secret for this crate, because it is too short, would hide half of every text.
    let secrets = found.into_iter().map(String::into_bytes);
    secrets.filter_map(|word| Secret::new(word).ok()).collect()
}

/// A submodule keeps its data in `modules/<name>` of the project that it is a part of. Its name may have a slash, and it may have
/// submodules too.
fn with_submodules(mut folders: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut places: Vec<_> = folders.iter().map(|one| one.join("modules")).collect();
    let mut looked_at = 0;
    while let Some(place) = places.pop() {
        for entry in place.read_dir().into_iter().flatten().flatten() {
            // Of a link this is false.
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            looked_at += 1;
            if looked_at > MOST_FOLDERS {
                return folders;
            }
            let folder = entry.path();
            if folder.join("HEAD").is_file() {
                places.push(folder.join("modules"));
                folders.push(folder);
            } else {
                places.push(folder);
            }
        }
    }
    folders
}

fn is_secret(name: &str) -> bool {
    let name = name.to_lowercase().replace(['-', '_'], "");
    NAMES.iter().any(|part| name.contains(part))
}

/// The words of one line that give a right. A line in a comment counts too, because whoever prints the file prints it.
fn words_of(line: &str) -> Vec<String> {
    let line = line.trim();
    let mut found = Vec::new();
    for (at, mark) in line.match_indices("://") {
        let rest = &line[at + mark.len()..];
        let is_over = |c: char| c == '/' || c == '"' || c.is_whitespace();
        let place = rest.split(is_over).next().unwrap_or_default();
        let Some((who, _)) = place.rsplit_once('@') else {
            continue;
        };
        let (name, password) = who.split_once(':').unwrap_or((who, ""));
        // With a token for a name the password is empty, or a fixed word.
        found.extend([name].into_iter().filter(|name| name.len() >= TOKEN));
        found.push(password);
    }
    // In the middle of a line: a query of an address, a command that hands a password over, a header for one call.
    let is_end = |c: char| c.is_whitespace() || "\"'`;&?\\".contains(c);
    let pairs = line.split(is_end).filter_map(|word| word.split_once('='));
    // A variable of the shell is the name of a secret, and not the secret.
    let values = pairs.filter(|(name, value)| is_secret(name) && !value.starts_with('$'));
    found.extend(values.map(|(_, value)| value));
    let small = line.to_ascii_lowercase();
    for (at, mark) in small.match_indices("authorization:") {
        let rest = &line[at + mark.len()..];
        let header = rest.split(['"', '\'']).next().unwrap_or_default();
        found.extend(header.split_whitespace());
    }
    let mut found: Vec<String> = found.into_iter().map(str::to_owned).collect();

    // A setting may stand on the line of its section.
    let has_title = line
        .split(']')
        .next()
        .is_some_and(|head| head.contains('"'));
    let end = if has_title { "\"]" } else { "]" };
    let head = line.strip_prefix('[').and_then(|head| head.split_once(end));
    let setting = head.map_or(line, |(_, rest)| rest);
    let (name, value) = setting.split_once('=').unwrap_or_default();
    let value = value_of(value);
    if is_secret(name) {
        found.push(value);
    } else if name.trim().eq_ignore_ascii_case("extraheader") {
        let (header, words) = value.split_once(':').unwrap_or_default();
        if !PLAIN_HEADERS.contains(&header.trim().to_lowercase().as_str()) {
            found.extend(words.split_whitespace().map(str::to_owned));
        }
    }
    found.retain(|word| !word.is_empty());
    found.sort();
    found.dedup();
    found
}

/// A value as git reads it: without its quotes, its escapes and the comment after it.
fn value_of(text: &str) -> String {
    let (mut value, mut is_quoted) = (String::new(), false);
    let mut letters = text.trim().chars();
    while let Some(letter) = letters.next() {
        match letter {
            '"' => is_quoted = !is_quoted,
            '#' | ';' if !is_quoted => break,
            '\\' => value.extend(letters.next()),
            _ => value.push(letter),
        }
    }
    value.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::words_of;

    #[test]
    fn a_word_that_gives_a_right_is_found_and_the_name_of_a_person_is_not() {
        // Put together here, because the check of this repository takes a whole one for a real one.
        let address = |who: &str| format!("https://{who}@example.com/a.git");
        let cases: [(String, &[&str]); 20] = [
            (address("someone:a-password"), &["a-password"]),
            (
                address("a-token-of-many-letters"),
                &["a-token-of-many-letters"],
            ),
            (address("someone"), &[]),
            ("url = ssh://git@example.com:22/a.git".into(), &[]),
            ("url = git@example.com:a/b.git".into(), &[]),
            (
                format!("[url \"{}\"]", address("x:in-a-title")),
                &["in-a-title"],
            ),
            (
                "extraheader = AUTHORIZATION: basic b64-word".into(),
                &["b64-word", "basic"],
            ),
            ("\toauthToken = \"of a tool\"".into(), &["of a tool"]),
            ("helper = store --file x".into(), &[]),
            (
                address("a-token-of-many-letters:x-oauth-basic"),
                &["a-token-of-many-letters", "x-oauth-basic"],
            ),
            (
                address("a-token-of-many-letters:"),
                &["a-token-of-many-letters"],
            ),
            (
                "[http] extraHeader = Authorization: Bearer in-one-line".into(),
                &["Bearer", "in-one-line"],
            ),
            (
                "helper = \"!f() { echo username=me; echo password=of-a-helper; }; f\"".into(),
                &["of-a-helper"],
            ),
            (
                "up = !git -c http.extraheader='Authorization: Bearer of-an-alias' push".into(),
                &["Bearer", "of-an-alias"],
            ),
            (
                "api-key = \"with \\\"quotes\\\"\" # and a comment".into(),
                &["with \"quotes\""],
            ),
            ("# token = no-longer-in-use".into(), &["no-longer-in-use"]),
            (
                "url = https://example.com/a?private_token=of-a-query&b=1".into(),
                &["of-a-query"],
            ),
            (
                "[http \"https://[::1]/\"] extraHeader = \"X-Key: a]\"".into(),
                &["a]"],
            ),
            ("extraheader = Accept: application/json".into(), &[]),
            (
                "helper = !f() { echo password=$MY_PASSWORD; }; f".into(),
                &[],
            ),
        ];
        for (line, words) in cases {
            assert_eq!(words_of(&line), words, "{line}");
        }
    }
}
