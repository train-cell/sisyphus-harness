use desktop_core::settings::{Settings, read, write};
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
