use desktop_core::program::{ProgramError, Sources, path_for_child, resolve};
use harness_protocol::brand::COMMAND;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

fn file(dir: &Path, name: &str, mode: u32) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, "#!/bin/sh\n").expect("a test file");
    fs::set_permissions(&path, fs::Permissions::from_mode(mode)).expect("its mode");
    path
}

fn home_with_program(root: &Path) -> PathBuf {
    let home = root.join("home");
    let bin = home.join("program/current/bin");
    fs::create_dir_all(&bin).expect("the install folder");
    file(&bin, COMMAND, 0o755);
    home
}

#[test]
fn the_environment_word_wins_when_it_names_an_executable_file() {
    let root = tempfile::tempdir().expect("a folder");
    let program = file(root.path(), "given", 0o755);
    let sources = Sources {
        env: Some(program.clone().into_os_string()),
        bundle_json: None,
        app_home: None,
    };
    assert_eq!(resolve(&sources), Ok(program));
}

#[test]
fn an_environment_word_that_is_not_a_usable_program_is_refused_and_never_falls_back() {
    let root = tempfile::tempdir().expect("a folder");
    let home = home_with_program(root.path());
    let plain = file(root.path(), "plain", 0o644);
    let folder = root.path().join("folder");
    fs::create_dir(&folder).expect("a folder");
    let hostile = [
        "bin/program".to_string(),
        root.path().join("missing").display().to_string(),
        folder.display().to_string(),
        plain.display().to_string(),
        String::new(),
    ];
    for value in hostile {
        let sources = Sources {
            env: Some(value.clone().into()),
            bundle_json: None,
            app_home: Some(home.clone()),
        };
        assert!(
            matches!(resolve(&sources), Err(ProgramError::EnvUnusable(_))),
            "accepted {value:?}"
        );
    }
}

#[test]
fn the_package_file_names_the_program_when_no_environment_word_is_set() {
    let root = tempfile::tempdir().expect("a folder");
    let program = file(root.path(), "packaged", 0o755);
    let json = root.path().join("program.json");
    fs::write(&json, format!(r#"{{"program":"{}"}}"#, program.display()))
        .expect("the package file");
    let sources = Sources {
        env: None,
        bundle_json: Some(json),
        app_home: None,
    };
    assert_eq!(resolve(&sources), Ok(program));
}

#[test]
fn a_broken_package_file_is_refused() {
    let root = tempfile::tempdir().expect("a folder");
    let program = file(root.path(), "packaged", 0o755);
    let hostile = [
        "not json".to_string(),
        r#"["x"]"#.to_string(),
        r#"{"program":"relative/program"}"#.to_string(),
        format!(r#"{{"program":"{}","extra":1}}"#, program.display()),
        r#"{"program":5}"#.to_string(),
        r#"{"program":"/does/not/exist"}"#.to_string(),
    ];
    for (index, text) in hostile.iter().enumerate() {
        let json = root.path().join(format!("program-{index}.json"));
        fs::write(&json, text).expect("the package file");
        let sources = Sources {
            env: None,
            bundle_json: Some(json),
            app_home: None,
        };
        assert!(
            matches!(resolve(&sources), Err(ProgramError::BundleUnusable(_))),
            "accepted {text:?}"
        );
    }
}

#[test]
fn the_install_place_of_the_home_is_used_when_nothing_else_names_a_program() {
    let root = tempfile::tempdir().expect("a folder");
    let home = home_with_program(root.path());
    let sources = Sources {
        env: None,
        bundle_json: None,
        app_home: Some(home.clone()),
    };
    assert_eq!(
        resolve(&sources),
        Ok(home.join("program/current/bin").join(COMMAND))
    );
}

/// A program that is there and cannot be used is another fault than one that was never installed, and the window says another sentence.
#[test]
fn what_is_there_and_cannot_be_used_is_not_called_missing() {
    let root = tempfile::tempdir().expect("a folder");
    let home = home_with_program(root.path());
    let program = home.join("program/current/bin").join(COMMAND);
    let gone = root.path().join("program.json");
    std::os::unix::fs::symlink(root.path().join("nowhere"), &gone).expect("a link");
    let of = |bundle_json: Option<&PathBuf>| Sources {
        env: None,
        bundle_json: bundle_json.cloned(),
        app_home: Some(home.clone()),
    };
    assert!(matches!(
        resolve(&of(Some(&gone))),
        Err(ProgramError::BundleUnusable(_))
    ));
    fs::set_permissions(&program, fs::Permissions::from_mode(0o600)).expect("its mode");
    assert!(matches!(
        resolve(&of(None)),
        Err(ProgramError::InstalledUnusable(_))
    ));
    fs::remove_file(&program).expect("it goes");
    std::os::unix::fs::symlink(root.path().join("nowhere"), &program).expect("a link");
    assert!(matches!(
        resolve(&of(None)),
        Err(ProgramError::InstalledUnusable(_))
    ));
}

#[test]
fn nothing_found_is_said_as_nothing_found() {
    let root = tempfile::tempdir().expect("a folder");
    let sources = Sources {
        env: None,
        bundle_json: None,
        app_home: Some(root.path().join("empty")),
    };
    assert_eq!(resolve(&sources), Err(ProgramError::NoneFound));
}

#[test]
fn a_window_from_the_finder_finds_the_programs_that_a_terminal_finds() {
    let etc = tempfile::tempdir().expect("a folder");
    fs::write(
        etc.path().join("paths"),
        "/usr/local/bin\n/usr/bin\n\nrelative\n/a:b\n",
    )
    .expect("the list");
    fs::create_dir(etc.path().join("paths.d")).expect("the folder");
    fs::write(
        etc.path().join("paths.d/10-more"),
        "/opt/tools/bin\n/usr/bin",
    )
    .expect("one more");
    let finder = "/usr/bin:/bin:/usr/sbin:/sbin";
    let expected = "/usr/local/bin:/usr/bin:/opt/tools/bin:/bin:/usr/sbin:/sbin";
    assert_eq!(path_for_child(Some(finder), etc.path()), expected);
    assert_eq!(path_for_child(None, etc.path()), expected);
    // A terminal has said already where the programs of the person lie.
    let own = "/Users/example/bin:/usr/bin";
    assert_eq!(path_for_child(Some(own), etc.path()), own);
    assert_eq!(path_for_child(None, Path::new("/no/such/folder")), finder);
}
