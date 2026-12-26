use desktop_core::settings::{Settings, read, work_folder, write};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

fn home() -> tempfile::TempDir {
    tempfile::tempdir().expect("a home")
}
fn file(home: &Path) -> PathBuf {
    home.join("config/desktop.json")
}

#[test]
fn a_new_home_has_no_notifications_and_keeps_the_menu_bar() {
    let home = home();
    let found = read(home.path());
    assert_eq!(found, Settings::default());
    assert!(!found.notifications && found.stays_in_menu_bar && found.project.is_none());
    assert!(!file(home.path()).exists(), "a look writes nothing");
}

#[test]
fn what_is_written_is_read_again_and_belongs_to_the_person_alone() {
    let home = home();
    let wanted = Settings {
        notifications: true,
        stays_in_menu_bar: false,
        project: Some(home.path().to_path_buf()),
    };
    write(home.path(), &wanted).expect("written");
    assert_eq!(read(home.path()), wanted);
    let mode = fs::metadata(file(home.path()))
        .expect("the file")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let folder = fs::metadata(home.path().join("config")).expect("the folder");
    assert_eq!(folder.permissions().mode() & 0o777, 0o700);
    let left: Vec<_> = fs::read_dir(home.path().join("config"))
        .expect("the folder")
        .collect();
    assert_eq!(left.len(), 1, "{left:?}");
}

/// A damaged file never turns something on.
#[test]
fn hostile_files_give_the_first_settings() {
    for text in [
        "",
        "not json",
        "[]",
        "null",
        r#"{"notifications":"true"}"#,
        r#"{"notifications":1}"#,
        r#"{"notifications":true,"more":1}"#,
        r#"{"project":"relative/folder","notifications":true}"#,
        r#"{"project":"/no/such/folder","notifications":true}"#,
        r#"{"project":7,"notifications":true}"#,
    ] {
        let home = home();
        fs::create_dir(home.path().join("config")).expect("the folder");
        fs::write(file(home.path()), text).expect("the file");
        let found = read(home.path());
        assert!(found.project.is_none(), "{text}");
        if !text.contains("folder") {
            assert_eq!(found, Settings::default(), "{text}");
        }
    }
}

/// The folder can go while the window is open. A child cannot start in a place that is not there.
#[test]
fn the_work_begins_in_the_chosen_folder_as_long_as_it_is_there() {
    let home = home();
    let chosen = home.path().join("έργο");
    fs::create_dir(&chosen).expect("the project");
    let person = Some(home.path().to_path_buf());
    assert_eq!(work_folder(Some(&chosen), person.clone()), chosen);
    fs::remove_dir(&chosen).expect("it goes");
    assert_eq!(work_folder(Some(&chosen), person.clone()), home.path());
    assert_eq!(work_folder(None, person), home.path());
    assert_eq!(work_folder(None, None), Path::new("/"));
}
