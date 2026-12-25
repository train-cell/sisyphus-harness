//! The words in the settings of git that give somebody a right: a token in the address of a remote, a header for a server, a password. Git
//! cannot work without its settings, so a command can read them, and what it prints goes to a model.

use super::Secret;
use crate::sandbox::{git_folders, read_file};
use std::path::Path;

/// The settings of a repository with thousands of branches are smaller.
const MOST: u64 = 4 << 20;
/// One word before the `@` of an address is the name of a person or a token. No name is so long.
const TOKEN: usize = 20;
/// What the name of a setting has in it whose value is a secret.
const NAMES: [&str; 5] = ["token", "password", "passwd", "smtppass", "secret"];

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
    let mut found = Vec::new();
    for file in folders
        .iter()
        .flat_map(|folder| ["config", "config.worktree"].map(|name| folder.join(name)))
    {
        // What cannot be read here a command cannot read either.
        let bytes = read_file(&file, MOST).unwrap_or_default();
        for line in String::from_utf8_lossy(&bytes).lines() {
            found.extend(words_of(line).into_iter().map(str::to_owned));
        }
    }
    // A word that is no secret for this crate, because it is too short, would hide half of every text.
    let secrets = found.into_iter().map(String::into_bytes);
    secrets.filter_map(|word| Secret::new(word).ok()).collect()
}

fn words_of(line: &str) -> Vec<&str> {
    let line = line.trim();
    let mut found = Vec::new();
    for (at, mark) in line.match_indices("://") {
        let rest = &line[at + mark.len()..];
        let is_over = |c: char| c == '/' || c == '"' || c.is_whitespace();
        let place = rest.split(is_over).next().unwrap_or_default();
        let Some((who, _)) = place.rsplit_once('@') else {
            continue;
        };
        match who.split_once(':') {
            Some((_, password)) => found.push(password),
            None if who.len() >= TOKEN => found.push(who),
            None => {}
        }
    }
    let Some((name, value)) = line.split_once('=').filter(|_| !line.starts_with('[')) else {
        return found;
    };
    let (name, value) = (name.trim().to_lowercase(), value.trim().trim_matches('"'));
    if name == "extraheader" {
        let (_, words) = value.split_once(':').unwrap_or_default();
        found.extend(words.split_whitespace());
    } else if NAMES.iter().any(|part| name.contains(part)) {
        found.push(value);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::words_of;

    #[test]
    fn a_word_that_gives_a_right_is_found_and_the_name_of_a_person_is_not() {
        // Put together here, because the check of this repository takes a whole one for a real one.
        let address = |who: &str| format!("https://{who}@example.com/a.git");
        let cases: [(String, &[&str]); 9] = [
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
                &["basic", "b64-word"],
            ),
            ("\toauthToken = \"of a tool\"".into(), &["of a tool"]),
            ("helper = store --file x".into(), &[]),
        ];
        for (line, words) in cases {
            assert_eq!(words_of(&line), words, "{line}");
        }
    }
}
