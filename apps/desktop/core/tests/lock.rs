use desktop_core::lock::{LockError, ask_to_show, take, was_asked_to_show};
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

/// The first start of the window can be the first start of anything here. Nobody else may look into the folder that it makes.
#[test]
fn a_home_that_the_window_makes_belongs_to_its_user_alone() {
    let root = tempfile::tempdir().expect("a folder");
    let home = root.path().join("new/home");
    let _held = take(&home).expect("the lock");
    for folder in [&home, &home.join("run")] {
        let mode = fs::metadata(folder)
            .expect("the folder")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o700, "{}", folder.display());
    }
}

#[test]
fn a_home_that_is_a_file_is_refused_without_a_lock() {
    let root = tempfile::tempdir().expect("a folder");
    let not_a_folder = root.path().join("home");
    fs::write(&not_a_folder, "x").expect("a file");
    assert!(matches!(take(&not_a_folder), Err(LockError::Io(_))));
}

#[test]
fn a_second_start_asks_the_first_one_to_show_itself_once() {
    let home = tempfile::tempdir().expect("a home");
    let _first = take(home.path()).expect("the first window");
    assert!(!was_asked_to_show(home.path()));
    assert!(take(home.path()).is_err());
    ask_to_show(home.path()).expect("the wish");
    assert!(was_asked_to_show(home.path()));
    assert!(!was_asked_to_show(home.path()), "one wish is one look");
}
