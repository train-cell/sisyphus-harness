//! What stays of the folder of a run when the program that removes it is killed, or cannot remove all of it. A later kernel goes on.
//!
//! These tests send signals only to the wardens that they started themselves, by their process ids.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{deep, probe_path};
use harness_trust::sandbox::warden::end_left_runs;
use nix::sys::stat::Mode;
use nix::unistd::mkfifo;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

/// The folder of a run that is over, and the open pipe with its last word.
fn over(boxes: &Path, files: usize) -> (PathBuf, File) {
    let folder = boxes.join("harness-box-test");
    fs::create_dir_all(folder.join("in")).unwrap();
    fs::set_permissions(&folder, Permissions::from_mode(0o700)).unwrap();
    for name in ["maker", "canary", "member", "in/sign", "in/go"] {
        fs::write(folder.join(name), "x").unwrap();
    }
    for number in 0..files {
        let inner = folder.join(format!("in/{}", number % 20));
        fs::create_dir_all(&inner).unwrap();
        let file = inner.join(format!("αρχείο {number}"));
        fs::write(&file, "x").unwrap();
        fs::set_permissions(&file, Permissions::from_mode(0o000)).unwrap();
    }
    // The kernel of this run is younger than every program, so nobody is asked to end.
    fs::write(folder.join("held"), u64::MAX.to_string()).unwrap();
    mkfifo(&folder.join("life"), Mode::S_IRUSR | Mode::S_IWUSR).unwrap();
    let mut life = OpenOptions::new()
        .read(true)
        .write(true)
        .open(folder.join("life"))
        .unwrap();
    life.write_all(b"d").unwrap();
    (folder, life)
}

/// What a kernel sees that comes some time later.
fn grow_old(folder: &Path) {
    let then = SystemTime::now() - Duration::from_secs(120);
    for path in [folder.join("maker"), folder.to_path_buf()] {
        if let Ok(file) = File::open(path) {
            file.set_modified(then).unwrap();
        }
    }
}

fn names(folder: &Path) -> BTreeSet<String> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect()
}

/// A kernel that comes later removes it. A program that another test starts at this moment holds a copy of every open file until its own
/// code runs, so one look can be too early.
fn is_gone_later(boxes: &Path, folder: &Path) -> bool {
    let until = Instant::now() + Duration::from_secs(60);
    while folder.exists() && Instant::now() < until {
        grow_old(folder);
        end_left_runs(boxes);
        std::thread::sleep(Duration::from_millis(5));
    }
    !folder.exists()
}

/// `HARNESS_KILL_ROUNDS` asks for more rounds than an ordinary check has time for.
#[test]
fn a_warden_that_is_killed_while_it_removes_leaves_a_folder_that_a_later_kernel_takes() {
    let rounds = std::env::var("HARNESS_KILL_ROUNDS").map_or(12, |text| text.parse().unwrap());
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    let mut in_the_middle = 0;
    for round in 0..rounds {
        let (folder, life) = over(&boxes, 1_500);
        let mut warden = Command::new(probe_path())
            .arg("sandbox-warden")
            .arg(&folder)
            .spawn()
            .unwrap();
        // It has begun to remove when the pipe is gone.
        let until = Instant::now() + Duration::from_secs(60);
        while folder.join("life").exists() {
            assert!(Instant::now() < until, "the warden did not begin");
        }
        std::thread::sleep(Duration::from_micros(round * 3_970 % 60_000));
        warden.kill().unwrap();
        warden.wait().unwrap();
        drop(life);
        let left = names(&folder);
        if !left.is_empty() {
            in_the_middle += 1;
            assert!(left.contains("maker"), "nobody can take it: {left:?}");
            let is_shut = !left.contains("member") || left.contains("canary");
            assert!(is_shut, "everybody looks like its program: {left:?}");
            // Whoever is only just making a folder is not disturbed.
            end_left_runs(&boxes);
            assert!(folder.exists(), "it was too young");
        }
        assert!(is_gone_later(&boxes, &folder), "{left:?}");
    }
    assert!(in_the_middle > 0, "no kill came in the middle");
}

/// A command can make them, and the kernel that comes after a kill has to live and to remove them.
#[test]
fn no_depth_of_folders_ends_a_kernel_or_stays() {
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    for levels in [1_200, 20_000] {
        let (folder, life) = over(&boxes, 0);
        drop(life);
        deep(&folder.join("in"), levels);
        assert!(
            is_gone_later(&boxes, &folder),
            "{levels}: {:?}",
            names(&folder)
        );
        assert_eq!(names(&boxes), BTreeSet::new());
    }
}

/// A file that its owner may not change stays, and the locks stay with it. A later kernel comes for the folder when it may.
#[test]
fn what_one_program_cannot_remove_stays_for_a_later_kernel() {
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    let (folder, life) = over(&boxes, 0);
    let kept = folder.join("in/sign");
    let flag = |flag: &str| {
        let set = Command::new("/usr/bin/chflags")
            .arg(flag)
            .arg(&kept)
            .status();
        assert!(set.unwrap().success());
    };
    flag("uchg");
    let ended = Command::new(probe_path())
        .arg("sandbox-warden")
        .arg(&folder)
        .status()
        .unwrap();
    drop(life);
    let left = names(&folder);
    let expected = ["held", "in", "maker"].map(str::to_owned);
    flag("nouchg");
    assert_eq!(left, BTreeSet::from(expected), "the warden ended: {ended}");
    assert!(is_gone_later(&boxes, &folder), "{:?}", names(&folder));
}
