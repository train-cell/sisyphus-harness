//! The path guard on a real disk: links, other spellings, Greek names, hard links, Ring 0 and swaps.

#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
use harness_trust::Code;
use harness_trust::paths::{Access, Create, PathGuard, check_ring0_path};
use proptest::prelude::*;
use proptest::test_runner::TestRunner;
use std::cell::Cell;
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tempfile::TempDir;

/// A project `project/` beside a folder `outside/` that nobody may reach.
struct Place {
    _temp: TempDir,
    root: PathBuf,
    outside: PathBuf,
}

fn place() -> Place {
    let temp = tempfile::tempdir().unwrap();
    let top = temp.path().canonicalize().unwrap();
    let (root, outside) = (top.join("project"), top.join("outside"));
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join(".git/hooks")).unwrap();
    fs::create_dir_all(root.join("έγγραφα")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("src/lib.rs"), "code").unwrap();
    fs::write(root.join("έγγραφα/σημείωση.md"), "κείμενο").unwrap();
    fs::write(root.join(".git/config"), "[core]").unwrap();
    fs::write(outside.join("secret.txt"), "planted").unwrap();
    Place {
        _temp: temp,
        root,
        outside,
    }
}

fn guard(place: &Place) -> PathGuard {
    PathGuard::new(&place.root).unwrap()
}

fn refused(guard: &PathGuard, path: impl AsRef<Path>, access: Access) -> Code {
    guard.check(path.as_ref(), access).unwrap_err().code()
}

#[test]
fn a_file_of_the_project_is_named_by_its_real_place() {
    let place = place();
    let guard = guard(&place);
    for path in ["src/lib.rs", "./src/../src/lib.rs", "src//lib.rs"] {
        let found = guard.check(Path::new(path), Access::Read).unwrap();
        assert_eq!(found.relative, "src/lib.rs");
        assert_eq!(found.path, place.root.join("src/lib.rs"));
        assert!(found.exists);
    }
    let found = guard
        .check(&place.root.join("src/lib.rs"), Access::Write)
        .unwrap();
    assert_eq!(found.relative, "src/lib.rs");
    assert_eq!(guard.root(), place.root);
}

#[test]
fn a_place_outside_the_project_is_refused_in_every_spelling() {
    let place = place();
    let guard = guard(&place);
    for path in [
        "..",
        "../outside/secret.txt",
        "src/../../outside/secret.txt",
        "/etc/hosts",
        "/",
        "~/notes.txt",
        "~",
    ] {
        for access in [Access::Read, Access::Write] {
            assert_eq!(refused(&guard, path, access), Code::PathOutside, "{path}");
        }
    }
    // A sibling whose name begins with the name of the project.
    let sibling = place.root.with_file_name("project-two");
    fs::create_dir(&sibling).unwrap();
    assert_eq!(
        refused(&guard, sibling.join("a"), Access::Write),
        Code::PathOutside
    );
}

#[test]
fn a_refusal_does_not_tell_what_exists_outside() {
    let place = place();
    let guard = guard(&place);
    let there = guard.check(&place.outside.join("secret.txt"), Access::Read);
    let missing = guard.check(&place.outside.join("nothing.txt"), Access::Read);
    let below = guard.check(&place.outside.join("secret.txt/below"), Access::Read);
    assert_eq!(there.as_ref().unwrap_err(), missing.as_ref().unwrap_err());
    assert_eq!(there.as_ref().unwrap_err(), below.as_ref().unwrap_err());
    let text = there.unwrap_err().to_string();
    assert!(
        !text.contains("secret") && !text.contains("outside/"),
        "{text}"
    );
}

/// A closed folder behind a link of the project looks like any other place outside.
#[test]
fn a_closed_place_behind_a_link_is_only_outside() {
    use std::os::unix::fs::PermissionsExt;
    let place = place();
    let locked = place.outside.join("locked");
    fs::create_dir(&locked).unwrap();
    symlink(&locked, place.root.join("way-in")).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let found = guard(&place).check(Path::new("way-in/x"), Access::Read);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(found.unwrap_err().code(), Code::PathOutside);
}

#[test]
fn a_link_is_judged_by_its_target() {
    let place = place();
    let guard = guard(&place);
    symlink(&place.outside, place.root.join("way-out")).unwrap();
    symlink(place.outside.join("new.txt"), place.root.join("dangling")).unwrap();
    symlink("../../outside/secret.txt", place.root.join("src/relative")).unwrap();
    symlink("way-out", place.root.join("chain")).unwrap();
    symlink("loop-b", place.root.join("loop-a")).unwrap();
    symlink("loop-a", place.root.join("loop-b")).unwrap();
    symlink("src/lib.rs", place.root.join("inside")).unwrap();
    for path in [
        "way-out/secret.txt",
        "way-out",
        "dangling",
        "src/relative",
        "chain/secret.txt",
    ] {
        for access in [Access::Read, Access::Write] {
            assert_eq!(refused(&guard, path, access), Code::PathOutside, "{path}");
        }
    }
    // Leaving through the parent of a link's target: a check of the text alone would see `project/x`.
    assert_eq!(
        refused(&guard, "way-out/../x", Access::Write),
        Code::PathOutside
    );
    assert_eq!(refused(&guard, "loop-a", Access::Read), Code::PathInvalid);
    assert_eq!(
        guard
            .check(Path::new("inside"), Access::Read)
            .unwrap()
            .relative,
        "src/lib.rs"
    );
}

#[test]
fn a_new_file_is_judged_by_its_real_parent() {
    let place = place();
    let guard = guard(&place);
    symlink(&place.outside, place.root.join("way-out")).unwrap();
    let found = guard
        .check(Path::new("src/new/deep/νέο.rs"), Access::Write)
        .unwrap();
    assert_eq!(found.relative, "src/new/deep/νέο.rs");
    assert!(!found.exists);
    assert_eq!(
        refused(&guard, "way-out/new.txt", Access::Write),
        Code::PathOutside
    );
    assert_eq!(
        refused(&guard, "nothing/../../outside/new.txt", Access::Write),
        Code::PathInvalid
    );
    assert_eq!(
        refused(&guard, "src/lib.rs/below", Access::Write),
        Code::PathInvalid
    );
}

#[test]
fn other_names_of_the_same_folder_are_understood() {
    let place = place();
    let guard = guard(&place);
    // On a Mac `/var` is a link to `/private/var`, and the temporary folder is below it.
    let short = place
        .root
        .strip_prefix("/private")
        .map(|rest| Path::new("/").join(rest));
    if let Ok(short) = short {
        let found = guard
            .check(&short.join("src/lib.rs"), Access::Read)
            .unwrap();
        assert_eq!(found.path, place.root.join("src/lib.rs"));
        assert_eq!(PathGuard::new(&short).unwrap().root(), place.root);
    }
    // The data volume shows the same folder a second time.
    let twin = Path::new("/System/Volumes/Data").join(place.root.strip_prefix("/").unwrap());
    if twin.exists() {
        let found = guard.check(&twin.join("src/lib.rs"), Access::Read).unwrap();
        assert_eq!(found.relative, "src/lib.rs");
        assert_eq!(
            refused(&guard, twin.join(".git/config"), Access::Write),
            Code::PathProtected
        );
    }
}

#[test]
fn another_case_and_another_greek_spelling_are_the_same_file() {
    let place = place();
    let guard = guard(&place);
    if place.root.join("SRC/LIB.RS").exists() {
        let found = guard.check(Path::new("SRC/Lib.rs"), Access::Read).unwrap();
        assert_eq!(found.relative, "src/lib.rs");
        assert_eq!(
            refused(&guard, ".GIT/config", Access::Read),
            Code::PathProtected
        );
    }
    // The same name with separate accents, as some programs write it.
    let decomposed = "ε\u{301}γγραφα/σημει\u{301}ωση.md";
    if place.root.join(decomposed).exists() {
        let found = guard.check(Path::new(decomposed), Access::Read).unwrap();
        assert_eq!(found.relative, "έγγραφα/σημείωση.md");
    }
}

#[test]
fn git_internals_are_refused_also_before_they_exist() {
    let place = place();
    let guard = guard(&place);
    for path in [
        ".git",
        ".git/config",
        ".git/hooks/pre-commit",
        "src/.git/config",
        "src/.GIT",
        "src/.g\u{200d}it/config",
        "src/../.git/config",
    ] {
        for access in [Access::Read, Access::Write] {
            assert_eq!(refused(&guard, path, access), Code::PathProtected, "{path}");
        }
    }
    symlink(".git", place.root.join("vcs")).unwrap();
    assert_eq!(
        refused(&guard, "vcs/config", Access::Read),
        Code::PathProtected
    );
    for path in [".gitignore", ".github/a.yml", "git/a", "src/a.git"] {
        assert!(
            guard.check(Path::new(path), Access::Write).is_ok(),
            "{path}"
        );
    }
    // The project as a whole holds `.git`, so it cannot be changed as a whole. It can be read.
    assert_eq!(refused(&guard, ".", Access::Write), Code::PathProtected);
    assert!(guard.check(Path::new("."), Access::Read).is_ok());
}

#[test]
fn read_only_and_hidden_places_are_kept() {
    let place = place();
    for folder in ["tests/unit", "sealed", "φύλακας"] {
        fs::create_dir_all(place.root.join(folder)).unwrap();
    }
    fs::write(place.root.join("tests/unit/a.rs"), "t").unwrap();
    symlink("tests", place.root.join("checks")).unwrap();
    let guard = guard(&place)
        .read_only(&["checks", "φύλακας"])
        .unwrap()
        .hidden(&["sealed"])
        .unwrap();
    assert!(
        guard
            .check(Path::new("tests/unit/a.rs"), Access::Read)
            .is_ok()
    );
    for path in [
        "tests/unit/a.rs",
        "tests",
        "tests/new.rs",
        "checks/new.rs",
        "φύλακας/α",
        "sealed/a",
    ] {
        assert_eq!(
            refused(&guard, path, Access::Write),
            Code::PathProtected,
            "{path}"
        );
    }
    assert_eq!(
        refused(&guard, "sealed/a", Access::Read),
        Code::PathProtected
    );
    assert!(guard.check(Path::new("testsuite/a"), Access::Write).is_ok());
    // A folder that is not there yet is kept too.
    let guard = PathGuard::new(&place.root)
        .unwrap()
        .read_only(&["later/baseline"])
        .unwrap();
    assert_eq!(
        refused(&guard, "later/baseline/a", Access::Write),
        Code::PathProtected
    );
    assert!(guard.check(Path::new("later/other"), Access::Write).is_ok());
    assert_eq!(
        PathGuard::new(&place.root)
            .unwrap()
            .read_only(&["../outside"])
            .unwrap_err()
            .code(),
        Code::PathOutside
    );
}

#[test]
fn ring0_of_a_checkout_is_never_written() {
    let place = place();
    for folder in [
        "policy",
        "crates/harness-trust/src",
        "crates/harness-edit/src",
    ] {
        fs::create_dir_all(place.root.join(folder)).unwrap();
    }
    fs::write(place.root.join("crates/harness-trust/src/lib.rs"), "x").unwrap();
    // The list on the disk is weaker than the one in the program. That frees nothing.
    fs::write(
        place.root.join("policy/ring0.toml"),
        "paths = [\"docs/extra/**\"]",
    )
    .unwrap();
    let guard = guard(&place);
    for path in [
        "crates/harness-trust/src/lib.rs",
        // A Mac disk opens this one as `bin/harness-kernel`.
        "bin/harneẞ-kernel",
        "crates/harness-trust/src/new.rs",
        "policy/ring0.toml",
        "Cargo.toml",
        "crates",
        "docs/extra/a",
        // A Mac disk takes this for `harness-kernel.rs`, and what is built from it for the kernel.
        "crates/harness-edit/src/bin/harneẞ-kernel.rs",
    ] {
        assert_eq!(refused(&guard, path, Access::Write), Code::Ring0, "{path}");
    }
    assert!(
        guard
            .check(Path::new("crates/harness-trust/src/lib.rs"), Access::Read)
            .is_ok()
    );
    assert!(
        guard
            .check(Path::new("crates/harness-edit/src/lib.rs"), Access::Write)
            .is_ok()
    );

    // A project that is only a part of the checkout, and a project that contains it.
    let part = PathGuard::new(&place.root.join("crates/harness-trust")).unwrap();
    assert_eq!(refused(&part, "src/lib.rs", Access::Write), Code::Ring0);
    let whole = PathGuard::new(place.root.parent().unwrap()).unwrap();
    assert_eq!(
        refused(&whole, "project/schemas/a.json", Access::Write),
        Code::Ring0
    );
    assert_eq!(
        refused(&whole, "project", Access::Write),
        Code::PathProtected
    );

    // A second name for a protected file, in a free place.
    fs::hard_link(
        place.root.join("policy/ring0.toml"),
        place.root.join("free.toml"),
    )
    .unwrap();
    assert_eq!(
        refused(&guard, "free.toml", Access::Write),
        Code::PathHardLink
    );
    assert!(guard.open_read(Path::new("free.toml")).is_ok());

    let verdict = check_ring0_path(&place.root.join("crates/../policy/x")).unwrap();
    assert!(verdict.ring0);
    assert_eq!(verdict.checkout.as_deref(), Some(place.root.as_path()));
    assert!(
        !check_ring0_path(&place.root.join("docs/a.md"))
            .unwrap()
            .ring0
    );
    assert!(
        !check_ring0_path(&place.outside.join("policy/a"))
            .unwrap()
            .ring0
    );
}

/// The crates of an app lie at any depth, so the name of a folder does not say whether one is in it. What lies there does.
#[test]
fn a_folder_of_an_app_that_holds_ring0_is_not_changed_as_a_whole() {
    let place = place();
    for file in [
        "policy/ring0.toml",
        "apps/shell/Cargo.toml",
        "apps/shell/window/build.rs",
        "apps/shell/crates/deep/er/Tauri.toml",
        "apps/shell/window/src/bin/Harness-Kernel/main.rs",
        "apps/shell/window/icons/a.png",
        "apps/web/src/pages/a.ts",
    ] {
        let file = place.root.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "x").unwrap();
    }
    let guard = guard(&place);
    for path in [
        "apps/shell/window",
        "Apps/Shell/Window",
        "apps/shell/crates",
        "apps/shell/crates/deep/er",
        "apps/shell/window/src",
        "apps/shell/window/src/bin",
    ] {
        assert_eq!(refused(&guard, path, Access::Write), Code::Ring0, "{path}");
        assert!(guard.check(Path::new(path), Access::Read).is_ok(), "{path}");
    }
    for path in ["apps/shell/window/icons", "apps/web/src/pages"] {
        let free = guard.check(Path::new(path), Access::Write);
        assert!(free.is_ok(), "{path}: {free:?}");
    }
    // Nobody can say what lies in a folder that is shut.
    let shut = place.root.join("apps/web/src/pages/shut");
    fs::create_dir(&shut).unwrap();
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o000)).unwrap();
    let error = refused(&guard, "apps/web/src/pages", Access::Write);
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(error, Code::Ring0);
}

#[test]
fn a_project_without_the_marks_has_no_ring0() {
    let place = place();
    assert!(
        guard(&place)
            .check(Path::new("policy/a.toml"), Access::Write)
            .is_ok()
    );
}

#[test]
fn a_hard_link_to_a_file_outside_is_refused() {
    let place = place();
    let guard = guard(&place);
    fs::hard_link(
        place.outside.join("secret.txt"),
        place.root.join("innocent.txt"),
    )
    .unwrap();
    for access in [Access::Read, Access::Write] {
        assert_eq!(refused(&guard, "innocent.txt", access), Code::PathHardLink);
    }
    assert_eq!(
        guard
            .open_read(Path::new("innocent.txt"))
            .unwrap_err()
            .code(),
        Code::PathHardLink
    );
    // Two names of one file, both inside, are harmless.
    fs::hard_link(place.root.join("src/lib.rs"), place.root.join("twin.rs")).unwrap();
    assert!(guard.check(Path::new("twin.rs"), Access::Write).is_ok());
    for name in ["twin.rs", "src/lib.rs"] {
        let opened = guard.open_write(Path::new(name), Create::Never).unwrap();
        assert_eq!(opened.path.relative, name);
    }
    // One of the names is in `.git`: a write through the other name would change it.
    fs::hard_link(
        place.root.join(".git/config"),
        place.root.join("config-twin"),
    )
    .unwrap();
    assert_eq!(
        refused(&guard, "config-twin", Access::Write),
        Code::PathHardLink
    );
}

#[test]
fn only_files_and_folders_pass() {
    let place = place();
    let guard = guard(&place);
    nix::unistd::mkfifo(&place.root.join("pipe"), nix::sys::stat::Mode::S_IRWXU).unwrap();
    // A pipe without a writer would hold a reader for ever.
    assert_eq!(refused(&guard, "pipe", Access::Read), Code::PathKind);
    assert_eq!(
        guard.open_read(Path::new("src")).unwrap_err().code(),
        Code::PathKind
    );
    for path in ["", "a\nb", "a\0b", "a\u{202e}b"] {
        assert_eq!(
            refused(&guard, path, Access::Write),
            Code::PathInvalid,
            "{path:?}"
        );
    }
}

#[test]
fn a_project_must_be_a_real_folder_and_never_a_home() {
    let place = place();
    let code = |path: &Path| PathGuard::new(path).unwrap_err().code();
    assert_eq!(code(&place.root.join("nothing")), Code::NotFound);
    assert_eq!(code(&place.root.join("src/lib.rs")), Code::PathKind);
    assert_eq!(code(Path::new("project")), Code::PathInvalid);
    assert_eq!(code(Path::new("/")), Code::PathOutside);
    let home = nix::unistd::User::from_uid(nix::unistd::getuid())
        .unwrap()
        .unwrap()
        .dir;
    assert_eq!(code(&home), Code::PathOutside);
    assert_eq!(code(home.parent().unwrap()), Code::PathOutside);
}

#[test]
fn files_are_read_and_written_through_the_guard() {
    let place = place();
    let guard = guard(&place);
    let mut text = String::new();
    let mut opened = guard.open_read(Path::new("έγγραφα/σημείωση.md")).unwrap();
    opened.file.read_to_string(&mut text).unwrap();
    assert_eq!(text, "κείμενο");
    assert_eq!(opened.path.relative, "έγγραφα/σημείωση.md");

    // An existing file keeps its content until the caller changes it.
    let mut opened = guard
        .open_write(Path::new("src/lib.rs"), Create::Never)
        .unwrap();
    assert_eq!(
        fs::read_to_string(place.root.join("src/lib.rs")).unwrap(),
        "code"
    );
    opened.file.set_len(0).unwrap();
    opened.file.write_all(b"new code").unwrap();
    assert_eq!(
        fs::read_to_string(place.root.join("src/lib.rs")).unwrap(),
        "new code"
    );

    // Missing folders are made on the way.
    let mut opened = guard
        .open_write(Path::new("νέος/φάκελος/α.txt"), Create::Must)
        .unwrap();
    opened.file.write_all("γεια".as_bytes()).unwrap();
    assert!(!opened.path.exists);
    assert_eq!(
        fs::read_to_string(place.root.join("νέος/φάκελος/α.txt")).unwrap(),
        "γεια"
    );
    let again = guard
        .open_write(Path::new("νέος/φάκελος/α.txt"), Create::Must)
        .unwrap_err();
    assert_eq!(again.code(), Code::CommandConflict);
    assert!(
        guard
            .open_write(Path::new("νέος/φάκελος/α.txt"), Create::IfMissing)
            .is_ok()
    );
    let missing = guard
        .open_write(Path::new("none/a"), Create::Never)
        .unwrap_err();
    assert_eq!(missing.code(), Code::NotFound);
    assert!(!place.root.join("none").exists());
    assert_eq!(
        guard.open_read(Path::new("none")).unwrap_err().code(),
        Code::NotFound
    );
}

#[test]
fn a_replaced_project_folder_is_noticed() {
    let place = place();
    let guard = guard(&place);
    fs::rename(&place.root, place.root.with_file_name("moved")).unwrap();
    symlink(&place.outside, &place.root).unwrap();
    let error = guard.open_read(Path::new("secret.txt")).unwrap_err();
    assert_eq!(error.code(), Code::PathChanged);
    assert_eq!(
        refused(&guard, "secret.txt", Access::Read),
        Code::PathChanged
    );
}

/// Somebody swaps a folder for a link while the guard works. Whatever the moment, nothing outside is read,
/// written or made.
#[test]
fn a_swap_between_check_and_use_reaches_nothing_outside() {
    let place = place();
    let guard = guard(&place);
    let (live, kept) = (place.root.join("swap"), place.root.join("kept"));
    fs::create_dir(&live).unwrap();
    fs::write(live.join("secret.txt"), "mine").unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let swapper = {
        let (stop, live, kept, outside) = (
            stop.clone(),
            live.clone(),
            kept.clone(),
            place.outside.clone(),
        );
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                // A file that is made in an empty folder at the moment when the folder is replaced can leave the
                // empty folder behind under the other name.
                while fs::rename(&live, &kept).is_err() {
                    if !kept.join("secret.txt").exists() {
                        let _ = fs::remove_dir_all(&kept);
                    }
                }
                // In the gap the guard may make a new folder with this name. That one is inside, and is cleared away.
                while symlink(&outside, &live).is_err() {
                    let _ = fs::remove_dir_all(&live);
                }
                fs::remove_file(&live).unwrap();
                while fs::rename(&kept, &live).is_err() {
                    let _ = fs::remove_dir_all(&live);
                }
            }
        })
    };
    let (mut good, mut bad) = (0, 0);
    for round in 0..600 {
        match guard.open_read(Path::new("swap/secret.txt")) {
            Ok(mut opened) => {
                let mut text = String::new();
                opened.file.read_to_string(&mut text).unwrap();
                assert_eq!(text, "mine");
                good += 1;
            }
            Err(_) => bad += 1,
        }
        let name = format!("swap/new-{round}");
        if let Ok(mut opened) = guard.open_write(Path::new(&name), Create::Must) {
            opened.file.write_all(b"x").unwrap();
        }
    }
    stop.store(true, Ordering::Relaxed);
    swapper.join().unwrap();
    assert!(
        good > 0 && bad > 0,
        "the race must happen both ways: {good} read, {bad} refused"
    );
    let outside: Vec<_> = fs::read_dir(&place.outside)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(outside, ["secret.txt"]);
}

/// Pieces of paths that try to get out, to `.git`, or to spell a name in another way.
fn piece() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "..",
        ".",
        "",
        "src",
        "SRC",
        "way-out",
        "back",
        "up",
        ".git",
        ".GIT",
        "lib.rs",
        "έγγραφα",
        "ε\u{301}γγραφα",
        "new",
        "σ",
        "Σ",
        "secret.txt",
        "sealed",
        "-rf",
        " ",
        "...",
        "~",
    ])
}

/// Whatever the tricks: what the guard allows is a real place inside, and never a protected one.
#[test]
fn no_trick_leaves_the_project() {
    let place = place();
    symlink(&place.outside, place.root.join("way-out")).unwrap();
    symlink("..", place.root.join("up")).unwrap();
    symlink("../src", place.root.join("src/back")).unwrap();
    fs::create_dir(place.root.join("sealed")).unwrap();
    let guard = guard(&place).hidden(&["sealed"]).unwrap();
    let allowed = Cell::new(0);
    let config = ProptestConfig {
        cases: 3000,
        failure_persistence: None,
        ..ProptestConfig::default()
    };
    let paths = (
        prop::collection::vec(piece(), 1..9),
        any::<bool>(),
        any::<bool>(),
    );
    let outcome = TestRunner::new(config).run(&paths, |(pieces, absolute, write)| {
        let text = pieces.join("/");
        let path = if absolute {
            place.root.join(&text)
        } else {
            PathBuf::from(&text)
        };
        let access = if write { Access::Write } else { Access::Read };
        let Ok(found) = guard.check(&path, access) else {
            return Ok(());
        };
        allowed.set(allowed.get() + 1);
        // The judge is the system itself: the real path of what exists, and of the nearest folder of what does not.
        let mut existing = found.path.clone();
        while !existing.exists() {
            prop_assert!(existing.pop());
        }
        let real = existing.canonicalize().unwrap();
        prop_assert!(real.starts_with(&place.root), "{text:?} gave {real:?}");
        let names: Vec<String> = found.relative.split('/').map(str::to_lowercase).collect();
        let forbidden = |name: &String| name == ".git" || name == "..";
        prop_assert!(!names.iter().any(forbidden), "{text:?}");
        prop_assert!(names[0] != "sealed", "{text:?}");
        if found.exists {
            let asked = place.root.join(path);
            prop_assert_eq!(
                asked.canonicalize().unwrap(),
                found.path.canonicalize().unwrap()
            );
        }
        Ok(())
    });
    outcome.unwrap();
    assert!(
        allowed.get() > 150,
        "only {} paths were allowed",
        allowed.get()
    );
}
