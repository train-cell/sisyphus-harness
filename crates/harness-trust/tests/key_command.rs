//! A key that a program of the owner prints. The program is always a script of the test, never a password manager.
#![cfg(unix)]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::secrets::{
    Fetched, KeyCommand, MemoryStore, Secret, SecretName, SecretStatus, SecretStore, redactor,
};
use harness_trust::{Code, Result};
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Put together at run time.
fn value(number: usize) -> String {
    ["sk", "test", &number.to_string(), "Zx81QvLm2Rk09pTqWe"].join("-")
}

fn name() -> SecretName {
    SecretName::new("cloud-key").unwrap()
}

/// No model works anywhere.
fn nowhere() -> Result<Vec<PathBuf>> {
    Ok(Vec::new())
}

struct Place(tempfile::TempDir);

impl Place {
    fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.path().canonicalize().unwrap().join(name)
    }

    /// A program with these lines, which writes a line into `starts` each time.
    fn program(&self, lines: &str) -> PathBuf {
        let path = self.path("manager");
        let starts = self.path("starts");
        let text = format!("#!/bin/sh\necho x >> '{}'\n{lines}\n", starts.display());
        fs::write(&path, text).unwrap();
        mode(&path, 0o700);
        path
    }

    fn starts(&self) -> usize {
        fs::read_to_string(self.path("starts")).map_or(0, |text| text.lines().count())
    }
}

fn mode(path: &Path, bits: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(bits)).unwrap();
}

fn words(program: &Path, more: &[&str]) -> Vec<String> {
    let first = program.to_str().unwrap();
    [first]
        .iter()
        .chain(more)
        .map(|&word| word.to_owned())
        .collect()
}

fn command(program: &Path) -> KeyCommand {
    KeyCommand::new(words(program, &[])).unwrap()
}

/// A store gives nothing back, so the redactor shows what is in it.
fn holds(store: &dyn SecretStore, value: &str) -> bool {
    redactor(store, &[name()]).is_ok_and(|known| known.text(&format!("<{value}>")) == "<***>")
}

fn set(fetched: &Fetched, store: &dyn SecretStore, command: &KeyCommand) {
    let printed = fetched.try_out(&name(), command).unwrap();
    fetched.set(store, &name(), command, printed).unwrap();
}

#[test]
fn a_request_gets_the_line_that_the_program_prints_and_the_store_never_has_it() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
    let fetched: Arc<Fetched> = Arc::default();
    set(&fetched, store.as_ref(), &command(&program));

    let given = fetched
        .store_for(Arc::clone(&store), &name(), true, &nowhere)
        .unwrap();
    assert!(holds(given.as_ref(), &value(1)));
    assert_eq!(store.status(&name()).unwrap(), SecretStatus::Missing);
    assert!(!format!("{given:?} {fetched:?} {store:?}").contains("Zx81"));
    // Whoever takes secrets out of a text knows it too.
    let known = harness_trust::redact::Redactor::new(&fetched.secrets().unwrap());
    assert_eq!(known.text(&format!("<{}>", value(1))), "<***>");
}

#[test]
fn the_program_is_asked_once_for_many_requests_and_again_when_it_is_forgotten() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
    let fetched: Arc<Fetched> = Arc::default();
    command(&program).keep(store.as_ref(), &name()).unwrap();
    assert_eq!(place.starts(), 0);

    let asks: Vec<_> = (0..8)
        .map(|_| {
            let (fetched, store) = (Arc::clone(&fetched), Arc::clone(&store));
            std::thread::spawn(move || {
                let given = fetched.store_for(store, &name(), true, &nowhere).unwrap();
                holds(given.as_ref(), &value(1))
            })
        })
        .collect();
    assert!(asks.into_iter().all(|ask| ask.join().unwrap()));
    assert_eq!(place.starts(), 1);

    // The key was changed at the manager.
    place.program(&format!("echo '{}'", value(2)));
    fetched.forget(&name());
    let given = fetched.store_for(store, &name(), true, &nowhere).unwrap();
    assert!(holds(given.as_ref(), &value(2)));
    assert_eq!(place.starts(), 2);
}

#[test]
fn where_nobody_sits_no_program_starts_and_what_it_has_printed_before_counts() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
    let fetched: Arc<Fetched> = Arc::default();
    command(&program).keep(store.as_ref(), &name()).unwrap();

    let empty = fetched
        .store_for(Arc::clone(&store), &name(), false, &nowhere)
        .unwrap();
    assert_eq!(
        redactor(empty.as_ref(), &[name()]).unwrap_err().code(),
        Code::SecretCommand
    );
    assert_eq!(place.starts(), 0);

    let asked = fetched
        .store_for(Arc::clone(&store), &name(), true, &nowhere)
        .unwrap();
    // The program is asked when the key is needed, and not before.
    assert_eq!(place.starts(), 0);
    assert!(holds(asked.as_ref(), &value(1)));
    let given = fetched.store_for(store, &name(), false, &nowhere).unwrap();
    assert!(holds(given.as_ref(), &value(1)));
    assert_eq!(place.starts(), 1);
}

#[test]
fn a_key_that_is_stored_asks_no_program_and_a_name_without_both_is_missing() {
    let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
    let fetched: Arc<Fetched> = Arc::default();
    let nothing = fetched
        .store_for(Arc::clone(&store), &name(), true, &nowhere)
        .unwrap();
    assert_eq!(nothing.status(&name()).unwrap(), SecretStatus::Missing);
    let secret = Secret::new(value(3).into_bytes()).unwrap();
    store.set(&name(), secret).unwrap();
    let given = fetched.store_for(store, &name(), false, &nowhere).unwrap();
    assert!(holds(given.as_ref(), &value(3)));
}

#[test]
fn a_command_takes_the_place_of_a_key_with_the_same_name() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let store = MemoryStore::default();
    let secret = Secret::new(value(3).into_bytes()).unwrap();
    store.set(&name(), secret).unwrap();
    let fetched: Arc<Fetched> = Arc::default();
    set(&fetched, &store, &command(&program));
    assert_eq!(store.status(&name()).unwrap(), SecretStatus::Missing);
    assert!(KeyCommand::of(&store, &name()).unwrap().is_some());
    assert!(KeyCommand::drop_of(&store, &name()).unwrap());
    assert!(!KeyCommand::drop_of(&store, &name()).unwrap());
    assert!(KeyCommand::of(&store, &name()).unwrap().is_none());
}

#[test]
fn the_words_reach_the_program_as_they_are_and_no_shell_reads_them() {
    let place = Place::new();
    let said = place.path("said");
    let program = place.program(&format!(
        "for word in \"$@\"; do echo \"$word\" >> '{}'; done\necho '{}'",
        said.display(),
        value(1)
    ));
    let evil = [
        "read",
        "op://a b/c",
        "; touch bad",
        "$(touch bad)",
        "a|b",
        "",
    ];
    let command = KeyCommand::new(words(&program, &evil)).unwrap();
    command.run().unwrap();
    let text = fs::read_to_string(said).unwrap();
    assert_eq!(text.lines().collect::<Vec<_>>(), evil);
}

#[test]
fn the_program_gets_nothing_of_this_program_but_what_a_manager_needs() {
    let place = Place::new();
    let said = place.path("said");
    let program = place.program(&format!(
        "/usr/bin/env > '{0}'\npwd >> '{0}'\ncat >> '{0}'\necho 'loud words' >&2\necho '{1}'",
        said.display(),
        value(1)
    ));
    // cargo gives this to every test, so it stands for whatever a kernel has.
    assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
    command(&program).run().unwrap();
    let text = fs::read_to_string(said).unwrap();
    let mut names: Vec<_> = text
        .lines()
        .filter_map(|line| line.split_once('=').map(|(name, _)| name))
        // The shell of the script adds these to its own.
        .filter(|name| !["PWD", "SHLVL", "_", "OLDPWD"].contains(name))
        .collect();
    names.sort_unstable();
    let known = ["HOME", "LOGNAME", "PATH", "USER"];
    assert!(names.contains(&"PATH"), "{names:?}");
    assert!(names.iter().all(|name| known.contains(name)), "{names:?}");
    assert_eq!(text.lines().last(), Some("/"));
}

#[test]
fn a_program_that_somebody_else_could_change_is_refused() {
    let place = Place::new();
    let refused = |words: Vec<String>| KeyCommand::new(words).unwrap_err().code();
    for words in [vec![], vec!["a\0b".into()], vec!["/bin/sh".into(); 65]] {
        assert_eq!(refused(words), Code::InvalidInput);
    }
    let program = place.program("echo x");
    for typed in ["manager", "./manager", "", "~/manager", "op read x"] {
        assert_eq!(refused(vec![typed.into()]), Code::SecretCommand, "{typed}");
    }
    // One that is there, but by another way from another folder.
    let from_here = format!("{}{}", "../".repeat(40), &program.to_str().unwrap()[1..]);
    assert!(Path::new(&from_here).exists());
    assert_eq!(refused(vec![from_here]), Code::SecretCommand);
    assert_eq!(
        refused(words(&place.path("nothing"), &[])),
        Code::SecretCommand
    );
    assert_eq!(refused(words(place.0.path(), &[])), Code::SecretCommand);
    let link = place.path("link");
    symlink(&program, &link).unwrap();
    KeyCommand::new(words(&link, &[])).unwrap();
    for bits in [0o720, 0o702, 0o600] {
        mode(&program, bits);
        assert_eq!(
            refused(words(&program, &[])),
            Code::SecretCommand,
            "{bits:o}"
        );
        assert_eq!(refused(words(&link, &[])), Code::SecretCommand, "{bits:o}");
    }
}

/// Whoever can write into a folder on the way to a file can put another file in its place.
#[test]
fn a_program_in_a_folder_of_everybody_is_refused() {
    let place = Place::new();
    let folder = place.path("tools");
    fs::create_dir_all(folder.join("bin")).unwrap();
    let program = folder.join("bin/manager");
    fs::write(&program, format!("#!/bin/sh\necho '{}'\n", value(1))).unwrap();
    mode(&program, 0o700);
    let command = command(&program);
    for open in [folder.join("bin"), folder.clone()] {
        mode(&open, 0o777);
        assert_eq!(command.run().unwrap_err().code(), Code::SecretCommand);
        // In such a folder, as the common one for temporary files is, everybody changes only what is their own.
        mode(&open, 0o1777);
        command.run().unwrap();
        mode(&open, 0o755);
        command.run().unwrap();
    }
}

#[test]
fn a_program_that_was_opened_to_others_since_is_not_started() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let command = command(&program);
    mode(&program, 0o777);
    assert_eq!(command.run().unwrap_err().code(), Code::SecretCommand);
    assert_eq!(place.starts(), 0);
}

#[test]
fn an_answer_that_is_no_key_is_refused_and_stands_in_no_error() {
    let place = Place::new();
    let long = "Zx81".repeat(1100);
    for lines in [
        "true".to_owned(),
        "echo Zx81".to_owned(),
        "echo 'Zx81: sign in first'".to_owned(),
        "echo 'κλειδί-Zx81-κλειδί'".to_owned(),
        format!("echo '{0}'; echo '{0}'", value(1)),
        format!("echo ' {}'", value(1)),
        format!("printf '%s\\033[31m' '{}'", value(1)),
        format!("echo '{long}'"),
        format!("echo '{}'; exit 3", value(1)),
        format!("echo '{}'; kill -9 $$", value(1)),
    ] {
        let command = command(&place.program(&lines));
        let error = command.run().unwrap_err();
        assert_eq!(error.code(), Code::SecretCommand, "{lines}");
        assert!(!format!("{error} {error:?}").contains("Zx81"), "{error}");
    }
    // Without a line break at its end, and with the one of another system.
    for lines in [
        format!("printf '%s' '{}'", value(1)),
        format!("printf '%s\\r\\n' '{}'", value(1)),
    ] {
        command(&place.program(&lines)).run().unwrap();
    }
}

#[test]
fn what_another_command_has_printed_for_the_name_does_not_count() {
    let place = Place::new();
    let program = place.program(&format!("echo '{}'", value(1)));
    let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
    let fetched: Arc<Fetched> = Arc::default();
    set(&fetched, store.as_ref(), &command(&program));
    // The store of the system is one for all homes of a person: another kernel has given the name another command.
    place.program(&format!("echo '{}'", value(2)));
    let other = KeyCommand::new(words(&program, &["other"])).unwrap();
    other.keep(store.as_ref(), &name()).unwrap();
    let given = fetched.store_for(store, &name(), true, &nowhere).unwrap();
    assert!(holds(given.as_ref(), &value(2)));
}
