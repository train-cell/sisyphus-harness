//! What a container finds in a real folder. The same places are closed as in the sandbox of Linux, which draws the same layers.

use super::*;
use crate::rules::{FROZEN, RuleSet};
use crate::sandbox::SandboxSpec;
use std::fs;
use std::os::unix::fs::symlink;

struct Case {
    _folder: tempfile::TempDir,
    project: PathBuf,
    spec: SandboxSpec,
}

fn case() -> Case {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let project = base.join("έργο");
    for name in [
        ".git/hooks",
        "src/deep",
        "tests",
        "sealed/inner",
        "node_modules/a",
        "κρυφά",
    ] {
        fs::create_dir_all(project.join(name)).unwrap();
    }
    fs::create_dir_all(base.join("outside")).unwrap();
    for name in [".env", "κρυφά/.env", "sealed/inner/.env", "src/a.py"] {
        fs::write(project.join(name), "x").unwrap();
    }
    fs::write(base.join("outside/.env"), "x").unwrap();
    let mut spec = SandboxSpec::new(vec!["true".to_owned()], &project);
    spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
    Case {
        _folder: folder,
        project,
        spec,
    }
}

impl Case {
    fn mounts(&self) -> Result<Vec<Mount>> {
        mounts(&Plan::new(&self.spec, &[]).unwrap(), &self.project)
    }

    fn found(&self) -> Vec<(String, How)> {
        let mut found: Vec<(String, How)> = self
            .mounts()
            .unwrap()
            .into_iter()
            .map(|mount| (mount.at.to_str().unwrap().to_owned(), mount.how))
            .collect();
        found.sort_by(|a, b| a.0.cmp(&b.0));
        found
    }
}

fn expect(list: &[(&str, How)]) -> Vec<(String, How)> {
    let mut list: Vec<(String, How)> = list
        .iter()
        .map(|(at, how)| ((*at).to_owned(), *how))
        .collect();
    list.sort_by(|a, b| a.0.cmp(&b.0));
    list
}

#[test]
fn a_container_that_reads_does_not_see_what_no_command_reads() {
    let mut case = case();
    case.spec.hidden = vec![case.project.join("sealed")];
    let all = [
        ("", How::Read),
        (".env", How::EmptyFile),
        ("κρυφά/.env", How::EmptyFile),
        // Nothing lies below it: a mount there would open it again.
        ("sealed", How::EmptyFolder),
    ];
    assert_eq!(case.found(), expect(&all));
}

#[test]
fn a_container_that_writes_leaves_what_no_command_changes() {
    let mut case = case();
    case.spec.writable = vec![case.project.clone()];
    case.spec.protected = vec![case.project.join("tests")];
    case.spec.unwritable = vec![("**/a.py".to_owned(), Vec::new())];
    case.spec.frozen = FROZEN.to_vec();
    let all = [
        ("", How::Write),
        (".git", How::Read),
        ("tests", How::Read),
        ("src/a.py", How::Read),
        ("node_modules", How::Read),
        (".env", How::EmptyFile),
        ("κρυφά/.env", How::EmptyFile),
        ("sealed/inner/.env", How::EmptyFile),
    ];
    assert_eq!(case.found(), expect(&all));
}

#[test]
fn only_the_scope_of_the_run_can_be_changed() {
    let mut case = case();
    case.spec.writable = vec![case.project.join("src")];
    case.spec.protected = vec![case.project.join("src/deep")];
    let found = case.found();
    assert!(found.contains(&(String::new(), How::Read)), "{found:?}");
    assert!(found.contains(&("src".to_owned(), How::Write)), "{found:?}");
    assert!(
        found.contains(&("src/deep".to_owned(), How::Read)),
        "{found:?}"
    );
}

/// A mount that is deeper wins in a container, whatever comes later in the list. So what is laid over a folder takes away what lay in it.
#[test]
fn what_is_protected_later_is_not_open_below() {
    let mut case = case();
    case.spec.writable = vec![case.project.join("src/deep")];
    case.spec.protected = vec![case.project.join("src")];
    let found = case.found();
    assert!(found.iter().all(|(_, how)| *how != How::Write), "{found:?}");
}

#[test]
fn a_checkout_of_this_product_keeps_its_ring_0() {
    let mut case = case();
    let ring0 = case.project.join("crates/harness-trust");
    fs::create_dir_all(ring0.join("src")).unwrap();
    fs::write(ring0.join("Cargo.toml"), "x").unwrap();
    case.spec.writable = vec![case.project.clone()];
    let found = case.found();
    let place = ("crates/harness-trust".to_owned(), How::Read);
    assert!(found.contains(&place), "{found:?}");
}

/// Tools and shared git data lie outside of the project, and nothing of them is in a container.
#[test]
fn nothing_outside_of_the_project_is_in_a_container() {
    let mut case = case();
    let outside = case.project.with_file_name("outside");
    case.spec.tools = vec![outside.clone()];
    case.spec.results = Some(outside.clone());
    symlink(&outside, case.project.join("link")).unwrap();
    symlink(outside.join(".env"), case.project.join("src/.env")).unwrap();
    let plan = Plan::new(&case.spec, &[]).unwrap();
    let found = mounts(&plan, &case.project).unwrap();
    let outside = outside.to_str().unwrap();
    for mount in &found {
        assert!(mount.at.is_relative(), "{mount:?}");
        assert!(!mount.at.to_str().unwrap().contains(outside), "{mount:?}");
    }
    assert_eq!(found[0].how, How::Read);
}

#[test]
fn a_closed_file_that_no_container_can_close_stops_the_command() {
    let case = case();
    fs::create_dir_all(case.project.join("a,b")).unwrap();
    fs::write(case.project.join("a,b/.env"), "x").unwrap();
    let found = case.mounts().unwrap();
    let entry = serde_json::json!({
        "kind": "container", "name": "tests", "image": format!("a/b@sha256:{}", "0".repeat(64)),
        "access": "read", "memory_mb": 64, "cpus": 1, "pids": 16, "minutes": 1,
    });
    let place: PlaceContainer = serde_json::from_value(entry).unwrap();
    let refused = words(&Container {
        place: &place,
        argv: &["true".to_owned()],
        folder: ".",
        name: &format!("harness-{}", "0".repeat(32)),
        home: "0123456789abcdef",
        user: "501:20",
        project: &case.project,
        mounts: &found,
    });
    assert_eq!(refused.unwrap_err().code(), "ERR_MOUNT_PATH");
}

/// The rules of the product, over a project with the names that they close.
#[test]
fn the_rules_of_the_product_close_the_same_files_in_a_container() {
    let mut case = case();
    for name in ["id_ed25519", ".npmrc", "notes.md"] {
        fs::write(case.project.join(name), "x").unwrap();
    }
    case.spec.unreadable = RuleSet::built_in().unreadable(false);
    let found = case.found();
    let closed = |name: &str| found.contains(&(name.to_owned(), How::EmptyFile));
    assert!(closed(".env") && closed("id_ed25519"), "{found:?}");
    assert!(!closed("notes.md"), "{found:?}");
}
