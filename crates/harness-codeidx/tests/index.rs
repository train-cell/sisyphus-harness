//! What the index keeps, and what it does with files that are not as they should be.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::{Asked, GapKind, Graph, Index, files_of};
use std::os::unix::fs::symlink;
use std::process::Command;

#[test]
fn a_symbol_is_found_by_a_part_of_its_name_the_closest_first() {
    let project = Project::of(&[(
        "a.py",
        "class Memory:\n    def remember(self): ...\n\ndef remembered(): ...\ndef Υπόλοιπο(): ...\n",
    )]);
    let graph = Graph::of(&project.index);
    let names = |asked: &str| {
        graph
            .search(asked, 10)
            .into_iter()
            .map(|(_, symbol)| symbol.name)
            .collect::<Vec<_>>()
    };
    assert_eq!(names("REMEMBER"), ["remember", "remembered"]);
    assert_eq!(names("Memory.remember"), ["remember"]);
    assert_eq!(names("member"), ["remember", "remembered"]);
    assert_eq!(names("υπόλοιπο"), ["Υπόλοιπο"]);
    assert_eq!(names("  "), Vec::<String>::new());
    assert_eq!(graph.search("e", 1).len(), 1);
    for unknown in [
        Asked::Symbol("nobody".into()),
        Asked::File("nobody.py".into()),
        Asked::Symbol("Other.remember".into()),
    ] {
        assert_eq!(graph.impact(&[unknown], 1), None);
    }
}

#[test]
fn links_and_paths_that_lead_out_are_not_read() {
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.py"), "def secret(): ...\n").unwrap();
    let mut project = Project::of(&[("a.py", "def one(): ...\n")]);
    symlink(
        outside.path().join("secret.py"),
        project.root().join("link.py"),
    )
    .unwrap();
    symlink(outside.path(), project.root().join("folder")).unwrap();
    project.update();
    let paths = [
        "a.py",
        "link.py",
        "folder/../../x.py",
        "../secret.py",
        "/etc/x.py",
        "gone.py",
    ]
    .map(str::to_owned);
    let mut index = Index::new();
    assert_eq!(index.update(project.root(), &paths).read, 1);
    for index in [&index, &project.index] {
        assert!(Graph::of(index).search("secret", 5).is_empty());
    }
}

#[test]
fn git_says_which_files_belong_to_a_project_and_starts_nothing() {
    let project = Project::of(&[
        ("a.py", "def one(): ...\n"),
        (".gitignore", "made/\n"),
        ("made/b.py", "def two(): ...\n"),
        ("νέο αρχείο.py", "def three(): ...\n"),
    ]);
    let git = |arguments: &[&str]| {
        let done = Command::new("git")
            .args(arguments)
            .current_dir(project.root())
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
    };
    git(&["init", "-q"]);
    git(&["add", "a.py"]);
    git(&["config", "core.fsmonitor", "touch started; false"]);
    assert_eq!(
        files_of(project.root()).unwrap(),
        [".gitignore", "a.py", "νέο αρχείο.py"]
    );
    assert!(!project.root().join("started").exists());
    // Another branch: files come and go, and the index follows.
    let mut project = project;
    project.update();
    assert_eq!(Graph::of(&project.index).search("t", 5).len(), 1);
    std::fs::remove_file(project.root().join("νέο αρχείο.py")).unwrap();
    project.write("a.py", "def other(): ...\n");
    project.update();
    let graph = Graph::of(&project.index);
    assert_eq!(
        (
            graph.search("one", 5).len(),
            graph.search("other", 5).len(),
            graph.search("three", 5).len()
        ),
        (0, 1, 0)
    );
}

#[test]
fn a_file_that_is_nested_very_deep_ends_nothing() {
    let deep = 60_000;
    let project = Project::of(&[
        (
            "a.py",
            &format!("x = {}{}\n", "(".repeat(deep), ")".repeat(deep)),
        ),
        (
            "b.ts",
            &format!("const x = {}1{};\n", "[".repeat(deep), "]".repeat(deep)),
        ),
        ("c.rs", &format!("fn f() {{ {} }}\n", "g(".repeat(deep))),
        ("d.py", "def one(): ...\n"),
    ]);
    assert_eq!(project.callers("one"), Vec::<String>::new());
    assert!(
        project
            .index
            .gaps()
            .iter()
            .any(|gap| gap.kind == GapKind::Syntax && gap.path == "c.rs")
    );
}

/// The code of this project itself, with the time that it takes.
#[test]
fn this_repository_is_read_in_a_few_seconds() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    let files = files_of(&root).unwrap();
    let begun = std::time::Instant::now();
    let mut index = Index::new();
    let first = index.update(&root, &files);
    let read = begun.elapsed();
    let begun = std::time::Instant::now();
    let graph = Graph::of(&index);
    let linked = begun.elapsed();
    println!(
        "{} files read in {read:.2?}, linked in {linked:.2?}, {} gaps",
        first.read,
        index.gaps().len()
    );
    assert!(first.read > 100);
    let begun = std::time::Instant::now();
    let impact = graph
        .impact(&[Asked::Symbol("canonical_sha256".into())], 2)
        .unwrap();
    println!(
        "impact in {:.2?}: {} callers, {} tests",
        begun.elapsed(),
        impact.callers.len(),
        impact.tests.len()
    );
    assert!(impact.callers.iter().any(|hit| hit.path.ends_with(".rs")));
    assert!(impact.callers.iter().any(|hit| hit.path.ends_with(".py")));
    assert!(!impact.tests.is_empty());
}

#[test]
fn a_place_that_this_program_may_not_look_at_leaves_a_gap() {
    use std::fs::{Permissions, set_permissions};
    use std::os::unix::fs::PermissionsExt;
    for with_git in [false, true] {
        let mut project = Project::of(&[
            ("a.py", "def one(): ...\n"),
            ("κλειστό/b.py", "from a import one\none()\n"),
            ("names/c.py", "from a import one\none()\n"),
        ]);
        if with_git {
            let done = Command::new("git")
                .args(["init", "-q"])
                .current_dir(project.root())
                .status();
            assert!(done.unwrap().success());
        }
        assert!(project.impact("one", 1).is_complete);
        let mode = |name: &str, mode| {
            set_permissions(project.root().join(name), Permissions::from_mode(mode)).unwrap()
        };
        // The first one cannot be listed. The names in the second one can, and nothing more.
        mode("κλειστό", 0o000);
        mode("names", 0o400);
        let files = files_of(project.root()).unwrap();
        let mut index = Index::new();
        index.update(project.root(), &files);
        let impact = Graph::of(&index)
            .impact(&[Asked::Symbol("one".into())], 1)
            .unwrap();
        mode("κλειστό", 0o700);
        mode("names", 0o700);
        assert!(!impact.is_complete, "{files:?}");
        let gaps: Vec<_> = impact
            .gaps
            .iter()
            .map(|gap| (gap.path.as_str(), gap.kind))
            .collect();
        assert_eq!(
            gaps,
            [
                ("names/c.py", GapKind::Unreadable),
                ("κλειστό/", GapKind::Unreadable)
            ],
            "{with_git}"
        );
        project.update();
        assert!(project.impact("one", 1).is_complete);
    }
}
