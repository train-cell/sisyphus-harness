use desktop_core::lock::{LockError, take};
use std::fs;
use std::os::unix::fs::PermissionsExt;

#[test]
fn the_first_start_takes_the_lock_and_a_second_one_is_refused() {
    let home = tempfile::tempdir().expect("a folder");
    let first = take(home.path()).expect("the first window takes the lock");
    assert!(matches!(take(home.path()), Err(LockError::AlreadyRunning)));
    drop(first);
}

#[test]
fn the_lock_is_free_again_when_the_first_window_ends() {
    let home = tempfile::tempdir().expect("a folder");
    let first = take(home.path()).expect("the first window takes the lock");
    drop(first);
    take(home.path()).expect("the lock is free after the first window ends");
}

#[test]
fn the_lock_file_is_private_to_its_user() {
    let home = tempfile::tempdir().expect("a folder");
    let _held = take(home.path()).expect("the lock");
    let mode = fs::metadata(home.path().join("run/desktop.lock"))
        .expect("the lock file")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn a_home_that_is_a_file_is_refused_without_a_lock() {
    let root = tempfile::tempdir().expect("a folder");
    let not_a_folder = root.path().join("home");
    fs::write(&not_a_folder, "x").expect("a file");
    assert!(matches!(take(&not_a_folder), Err(LockError::Io(_))));
}
