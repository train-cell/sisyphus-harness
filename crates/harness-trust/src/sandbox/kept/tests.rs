//! What counts as brought, and what a search says that did not come to its end.

use super::*;
use std::os::unix::fs::symlink;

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
        Kept::within(top.clone(), top, None, &patterns, entries)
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
