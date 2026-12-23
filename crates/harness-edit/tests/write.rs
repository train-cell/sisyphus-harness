//! The new file takes the place of the old one in one step, with its rights, or nothing happens.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_edit::{Code, digest, write};
use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::Path;

fn names(folder: &Path) -> Vec<String> {
    let all = fs::read_dir(folder).unwrap();
    let mut names: Vec<_> = all
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn a_file_gets_its_new_content_and_keeps_its_rights() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("αρχείο με κενά.sh");
    fs::write(&path, "old\n").unwrap();
    fs::set_permissions(&path, Permissions::from_mode(0o751)).unwrap();
    write(&path, &digest(b"old\n"), "νέο\n".as_bytes()).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "νέο\n");
    assert_eq!(fs::metadata(&path).unwrap().mode() & 0o7777, 0o751);
    assert_eq!(names(folder.path()).len(), 1);
}

#[test]
fn a_file_of_another_version_a_link_and_a_folder_are_left_alone() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("a");
    fs::write(&path, "somebody was here\n").unwrap();
    let error = write(&path, &digest(b"old\n"), b"new\n").unwrap_err();
    assert_eq!(error.code, Code::StaleBase);
    let link = folder.path().join("link");
    symlink(&path, &link).unwrap();
    for wrong in [
        &link,
        &folder.path().join("missing"),
        &folder.path().to_path_buf(),
    ] {
        assert_eq!(
            write(wrong, &digest(b"somebody was here\n"), b"new\n")
                .unwrap_err()
                .code,
            Code::Io
        );
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), "somebody was here\n");
    assert_eq!(names(folder.path()), ["a", "link"]);
}

#[test]
fn a_file_that_nobody_may_write_stays_and_leaves_nothing_behind() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("a");
    fs::write(&path, "old\n").unwrap();
    fs::set_permissions(&path, Permissions::from_mode(0o444)).unwrap();
    assert_eq!(
        write(&path, &digest(b"old\n"), b"new\n").unwrap_err().code,
        Code::Io
    );
    assert_eq!(names(folder.path()), ["a"]);
    assert_eq!(fs::read_to_string(&path).unwrap(), "old\n");
}

/// Two programs write at the same time, each on what it has read. One of them is told that the file is another one now, or both
/// came after each other; the file is always whole.
#[test]
fn two_writers_never_mix() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("a");
    for _ in 0..40 {
        fs::write(&path, "old\n").unwrap();
        let texts = ["α".repeat(50_000), "β".repeat(50_000)];
        let done: Vec<bool> = std::thread::scope(|scope| {
            let tasks: Vec<_> = texts
                .iter()
                .map(|text| {
                    scope.spawn(|| write(&path, &digest(b"old\n"), text.as_bytes()).is_ok())
                })
                .collect();
            tasks.into_iter().map(|task| task.join().unwrap()).collect()
        });
        assert!(done.contains(&true));
        let now = fs::read_to_string(&path).unwrap();
        assert!(texts.contains(&now));
        assert_eq!(names(folder.path()), ["a"]);
    }
}
