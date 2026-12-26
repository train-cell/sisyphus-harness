//! What counts as brought, and what a search says that did not come to its end.

use super::*;
use crate::sandbox::{SandboxSpec, plan::Plan};
use std::os::unix::fs::{PermissionsExt, symlink};

struct Project {
    _folder: tempfile::TempDir,
    top: PathBuf,
}

impl Project {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let top = folder.path().canonicalize().unwrap();
        fs::create_dir(top.join("src")).unwrap();
        Self {
            _folder: folder,
            top,
        }
    }

    fn write(&self, name: &str) {
        let path = self.top.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "x").unwrap();
    }

    fn kept_within(&self, entries: usize) -> Result<Kept> {
        let packages = vec!["**/node_modules/**".to_owned()];
        let patterns =
            ["**/CLAUDE.md", "**/.claude/**"].map(|one| (one.to_owned(), packages.clone()));
        let top = vec![self.top.clone()];
        Kept::within(top.clone(), Search::of(top, None, &patterns), entries)
    }

    fn kept(&self) -> Kept {
        self.kept_within(MAX_ENTRIES).unwrap()
    }

    fn has(&self, name: &str) -> bool {
        self.top.join(name).symlink_metadata().is_ok()
    }
}

/// The names of a repository without a folder `.git`, as git looks for them.
#[test]
fn every_folder_that_git_takes_for_a_repository_is_found() {
    for (names, is_meant) in [
        (vec!["r/HEAD", "r/objects/a", "r/refs/a"], true),
        (vec!["r/head", "r/Objects/a", "r/REFS/a"], true),
        (vec!["r/HEAD", "r/commondir"], true),
        (
            vec!["node_modules/r/HEAD", "node_modules/r/commondir"],
            true,
        ),
        (vec!["r/HEAD", "r/objects/a"], false),
        (vec!["r/HEAD", "r/refs/a"], false),
        (vec!["r/objects/a", "r/refs/a"], false),
    ] {
        let project = Project::new();
        let kept = project.kept();
        names.iter().for_each(|name| project.write(name));
        assert_eq!(kept.put_aside().is_err(), is_meant, "{names:?}");
        assert_eq!(project.has(names[0]), !is_meant, "{names:?}");
        assert_eq!(kept.put_aside(), Ok(()), "{names:?}, once more");
        // One that was there is a protected part, and nobody puts it aside.
        let project = Project::new();
        names.iter().for_each(|name| project.write(name));
        let kept = project.kept();
        assert_eq!(kept.git().len(), usize::from(is_meant), "{names:?}");
        assert_eq!(kept.put_aside(), Ok(()));
    }
}

#[test]
fn a_folder_of_git_is_known_in_every_spelling_of_a_disk() {
    for name in [".git", ".GIT", ".Git", ".g\u{200c}it", ".gi\u{feff}t"] {
        let project = Project::new();
        let kept = project.kept();
        project.write(&format!("src/{name}/config"));
        let error = kept.put_aside().unwrap_err();
        assert_eq!(error.code(), Code::PathProtected, "{name}");
        assert!(!project.has(&format!("src/{name}")), "{name}");
    }
    let project = Project::new();
    let kept = project.kept();
    for name in [".gitignore", ".github/a", "git/a", "x.git/a", ".gitt/a"] {
        project.write(&format!("src/{name}"));
    }
    assert_eq!(kept.put_aside(), Ok(()));
}

/// The project of a person can be too large before a command. After it, the command has made it so, and every file counts.
#[test]
fn a_command_cannot_hide_a_file_behind_many_others() {
    let project = Project::new();
    let kept = project.kept_within(200).unwrap();
    for number in 0..3_000 {
        project.write(&format!("src/{}/{number}", number % 50));
    }
    for folder in ["a", "src/7", "zz"] {
        project.write(&format!("{folder}/CLAUDE.md"));
    }
    let error = kept.put_aside().unwrap_err();
    assert!(!error.message().contains("its end"), "{error}");
    for folder in ["a", "src/7", "zz"] {
        assert!(
            project.has(&format!("{folder}/CLAUDE.md.put-aside")),
            "{folder}"
        );
    }
    let error = project.kept_within(200).unwrap_err();
    assert!(error.message().contains("too large"), "{error}");
}

#[test]
fn a_search_without_time_says_so_and_still_puts_aside_what_it_has_seen() {
    let project = Project::new();
    let kept = project.kept();
    assert_eq!(kept.put_aside_until(Instant::now()), Ok(()), "a few files");
    project.write("CLAUDE.md");
    project.write("src/CLAUDE.md");
    let error = kept.put_aside_until(Instant::now()).unwrap_err();
    assert!(!error.message().contains("its end"), "{error}");
    for number in 0..2_000 {
        project.write(&format!("src/{number}"));
    }
    let error = kept.put_aside_until(Instant::now()).unwrap_err();
    assert_eq!(error.code(), Code::PathProtected);
    assert!(error.message().contains("its end"), "{error}");
}

/// The first command makes a link that shows nothing, and the second one a package behind it.
#[test]
fn a_link_that_shows_a_kept_file_only_later_is_put_aside_then() {
    let project = Project::new();
    project.write("node_modules/q/a.js");
    let link = project.top.join("src/q");
    let kept = project.kept();
    symlink("../node_modules/q", &link).unwrap();
    assert_eq!(kept.put_aside(), Ok(()));
    let kept = project.kept();
    project.write("node_modules/q/CLAUDE.md");
    kept.put_aside().unwrap_err();
    // Under another name the link would still show it.
    let text = fs::read_to_string(project.top.join("src/q.put-aside")).unwrap();
    assert!(!project.has("src/q") && text == "This was a link to ../node_modules/q\n");
    fs::remove_file(project.top.join("src/q.put-aside")).unwrap();
    // One that showed it before belongs to the person. Another link in its place does not.
    symlink("../node_modules/q", &link).unwrap();
    let kept = project.kept();
    assert_eq!(kept.put_aside(), Ok(()));
    fs::rename(&link, project.top.join("src/old")).unwrap();
    symlink("../node_modules", &link).unwrap();
    kept.put_aside().unwrap_err();
    assert!(!project.has("src/q"));
}

/// Two commands can run in one project. While the files of the first are put aside, the second exchanges the folder around them for a link.
#[test]
fn nothing_is_put_aside_behind_a_link_that_took_the_place_of_a_folder() {
    let (project, other) = (Project::new(), Project::new());
    other.write("CLAUDE.md");
    let link = project.top.join("src/p");
    symlink(&other.top, &link).unwrap();
    assert!(!aside(&link.join("CLAUDE.md"), |_| false));
    symlink("CLAUDE.md", other.top.join("GEMINI.md")).unwrap();
    assert!(!aside_link(&link.join("GEMINI.md")));
    let mut names: Vec<_> = fs::read_dir(&other.top)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["CLAUDE.md", "GEMINI.md", "src"]);
}

/// Nobody could see what was in it. So nothing in it gets another name, and it is shut again, so that nobody reads it before a person looks.
#[test]
fn a_file_in_a_folder_that_was_shut_before_stays_when_a_command_opens_it() {
    for opened in [0o700, 0o500, 0o755] {
        let project = Project::new();
        project.write("docs/shut/CLAUDE.md");
        let shut = project.top.join("docs/shut");
        let chmod = |mode| fs::set_permissions(&shut, fs::Permissions::from_mode(mode)).unwrap();
        chmod(0o000);
        let kept = project.kept();
        chmod(opened);
        let error = kept.put_aside().unwrap_err();
        assert!(error.message().contains("docs/shut"), "{error}");
        let mode = fs::metadata(&shut).unwrap().mode() & 0o7777;
        assert_eq!(mode, 0, "{opened:o}: {error}");
        chmod(0o700);
        assert!(project.has("docs/shut/CLAUDE.md"), "{opened:o}: {error}");
    }
    // With nothing of this kind in it the command has done no harm, and it stays open.
    let project = Project::new();
    project.write("docs/shut/a.md");
    let shut = project.top.join("docs/shut");
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o000)).unwrap();
    let kept = project.kept();
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(kept.put_aside(), Ok(()));
    assert_eq!(fs::metadata(&shut).unwrap().mode() & 0o7777, 0o755);
}

/// A name in the list can stand for another file a moment later. One that was there before keeps its name.
#[test]
fn a_file_that_is_known_by_its_number_is_not_put_aside() {
    let project = Project::new();
    project.write("CLAUDE.md");
    let path = project.top.join("CLAUDE.md");
    let number = number_at(&path).unwrap();
    assert!(!aside(&path, |it| it == number));
    assert!(project.has("CLAUDE.md"));
    assert!(aside(&path, |it| it != number));
    assert!(project.has("CLAUDE.md.put-aside"));
}

/// Git reads `HEAD` as a file. Three folders with such names are parts of a page.
#[test]
fn a_folder_with_the_name_head_makes_no_repository() {
    let project = Project::new();
    let kept = project.kept();
    for name in ["head/a.ts", "objects/a.ts", "refs/a.ts", "commondir"] {
        project.write(&format!("src/{name}"));
    }
    assert_eq!(kept.put_aside(), Ok(()));
    assert!(project.has("src/head/a.ts") && project.kept().git().is_empty());
}

#[test]
fn a_look_behind_a_link_that_has_no_end_in_time_says_so() {
    let project = Project::new();
    for number in 0..2_000 {
        project.write(&format!("node_modules/q/{number}"));
    }
    let doors = Doors {
        open: &is_usable,
        is_new_git: &|_| false,
    };
    let link = project.top.join("src/q");
    symlink("../node_modules/q", &link).unwrap();
    let mut kept = project.kept();
    // Only the link is looked at, so the walk through the project itself does not stop first.
    kept.areas = vec![project.top.join("src")];
    fs::rename(&link, project.top.join("src/new")).unwrap();
    let mut limit = Limit {
        entries: usize::MAX,
        until: Some(Instant::now()),
    };
    assert!(
        kept.search
            .below(&kept.areas[0], &doors, &mut limit)
            .is_whole
    );
    let error = kept.put_aside_until(Instant::now()).unwrap_err();
    assert!(error.message().contains("its end"), "{error}");
}

/// A link leads out of the scope. What this user has shut there is no work of the command.
#[test]
fn a_look_behind_a_link_opens_nothing_where_the_command_could_not_write() {
    let project = Project::new();
    project.write("node_modules/q/shut/a");
    let shut = project.top.join("node_modules/q/shut");
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o000)).unwrap();
    let mut kept = project.kept();
    kept.areas = vec![project.top.join("src")];
    kept.shut.clear();
    symlink("../node_modules/q", project.top.join("src/q")).unwrap();
    let outcome = kept.put_aside();
    let mode = fs::metadata(&shut).unwrap().mode() & 0o7777;
    fs::set_permissions(&shut, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(mode, 0);
    let error = outcome.unwrap_err();
    assert!(error.message().contains("node_modules/q/shut"), "{error}");
}

/// A run can have one folder of a checkout as its place. No line of a profile looks into a folder that is moved, and on Linux none refuses a new
/// name, so what Ring 0 names below such a place is looked for there as in the whole checkout.
#[test]
fn what_a_folder_brings_into_a_part_of_a_checkout_is_put_aside() {
    let brings = |own: &str, name: &str| {
        let project = Project::new();
        for file in [
            "policy/ring0.toml",
            "apps/shell/window/build.rs",
            "crates/harness-edit/Cargo.toml",
            "packages/hooks/package.json",
        ] {
            project.write(file);
        }
        let place = project.top.join(own);
        fs::create_dir_all(&place).unwrap();
        let mut spec = SandboxSpec::new(vec!["true".to_owned()], &place);
        spec.writable = vec![place];
        let plan = Plan::new(&spec, &[]).unwrap();
        project.write(&format!("{own}/{name}"));
        let told = plan.kept.put_aside().is_err();
        assert_eq!(
            told,
            !project.has(&format!("{own}/{name}")),
            "{own}: {name}"
        );
        assert!(project.has("apps/shell/window/build.rs"), "{own}: {name}");
        told
    };
    for (own, name) in [
        ("apps/shell/window", "src/bin/harness-kernel.rs"),
        ("apps/shell/window", "more/build.rs"),
        ("apps/shell/window", "more/deep/er/Cargo.toml"),
        ("apps/shell/window", "more/tauri.macos.conf.json"),
        ("apps/shell", "window/src/bin/harness-kernel/main.rs"),
        ("apps/shell/window/src", "bin/harness-kernel.rs"),
        ("apps/shell/window/src/bin", "harness-kernel.rs"),
        ("apps/web/src", "more/Cargo.toml"),
        ("crates/harness-edit", "build.rs"),
        ("crates/harness-edit", "src/bin/harness-kernel.rs"),
    ] {
        assert!(brings(own, name), "{own}: {name}");
    }
    for (own, name) in [
        ("apps/shell/window", "src/bin/window.rs"),
        ("apps/web/src", "more/package.json"),
        ("crates/harness-edit", "tests/one.rs"),
        ("packages/hooks", "test/fixtures/Cargo.toml"),
        ("docs", "Cargo.toml"),
    ] {
        assert!(!brings(own, name), "{own}: {name}");
    }
}
