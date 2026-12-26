//! What stays of the folder of a run when the program that removes it is killed, or cannot remove all of it. A later kernel goes on.
//!
//! These tests send signals only to the wardens that they started themselves, by their process ids.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{deep, long_names, probe_path};
use harness_trust::sandbox::remove_tree;
use harness_trust::sandbox::warden::end_left_runs;
use nix::sys::stat::Mode;
use nix::unistd::mkfifo;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions, Permissions};
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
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
    is_gone_within(Duration::from_secs(60), boxes, folder)
}

fn is_gone_within(patience: Duration, boxes: &Path, folder: &Path) -> bool {
    let until = Instant::now() + patience;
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

/// A command can also give names that fill a whole path by themselves. What a link shows is not touched.
#[test]
fn no_length_of_a_name_keeps_a_folder_there() {
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let kept = elsewhere.path().join("kept");
    fs::write(&kept, "of somebody else").unwrap();
    let (folder, life) = over(&boxes, 0);
    drop(life);
    long_names(&folder.join("in"), elsewhere.path());
    let gone = is_gone_within(Duration::from_secs(20), &boxes, &folder);
    assert!(gone, "{:?}", names(&folder.join("in")));
    assert_eq!(names(&boxes), BTreeSet::new());

    // The place of the folder can be long by itself.
    let mut top = boxes.join("m".repeat(200));
    while top.as_os_str().len() < 700 {
        top.push("m".repeat(200));
    }
    fs::create_dir_all(&top).unwrap();
    long_names(&top, elsewhere.path());
    remove_tree(&top);
    assert!(!top.exists(), "{:?}", names(&top));
    assert_eq!(fs::read_to_string(&kept).unwrap(), "of somebody else");
    assert_eq!(names(elsewhere.path()).len(), 1);
}

/// A command can give the names that the removal uses itself, and it can put a link in the place of each folder.
#[test]
fn a_link_is_removed_and_never_what_it_shows() {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let elsewhere = base.join("elsewhere");
    fs::create_dir_all(elsewhere.join("deep")).unwrap();
    fs::write(elsewhere.join("deep/kept"), "of somebody else").unwrap();
    let top = base.join("top");
    fs::create_dir_all(top.join("a/b/up-1")).unwrap();
    fs::create_dir_all(top.join("up-3/up-1/up-3")).unwrap();
    fs::write(top.join("up-2"), "").unwrap();
    fs::write(top.join("up-3/up-1/up-3/file"), "").unwrap();
    for place in ["up-1", "a/up-1", "a/b/link", "up-3/up-1/up-2"] {
        symlink(&elsewhere, top.join(place)).unwrap();
    }
    remove_tree(&top);
    assert!(!top.exists(), "{:?}", names(&top));
    // The folder itself can have become one.
    symlink(&elsewhere, &top).unwrap();
    remove_tree(&top);
    let kept = fs::read_to_string(elsewhere.join("deep/kept"));
    assert_eq!(kept.unwrap(), "of somebody else");
}

/// A small disk of this test, away again at the end of it.
struct Disk(PathBuf);

impl Disk {
    fn mounted_at(place: PathBuf, image: &Path) -> Self {
        let hdiutil = |words: &[&str], file: &Path| {
            let mut command = Command::new("/usr/bin/hdiutil");
            let done = command.args(words).arg(file).status();
            assert!(done.unwrap().success());
        };
        hdiutil(&["create", "-quiet", "-size", "4m", "-fs", "HFS+"], image);
        let point = place.to_str().unwrap().to_owned();
        let quiet = ["attach", "-quiet", "-nobrowse", "-noautoopen"];
        hdiutil(&[&quiet[..], &["-mountpoint", &point]].concat(), image);
        Self(place)
    }
}

impl Drop for Disk {
    fn drop(&mut self) {
        let mut command = Command::new("/usr/bin/hdiutil");
        let words = ["detach", "-quiet", "-force"];
        // intentionally ignored: the assertion of the test says more.
        let _ = command.args(words).arg(&self.0).status();
    }
}

/// Only a person can have mounted it there, and what is on it is not of the run.
#[test]
fn another_disk_in_the_folder_is_not_emptied() {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let top = base.join("top");
    fs::create_dir_all(top.join("disk")).unwrap();
    fs::write(top.join("file"), "of the run").unwrap();
    let disk = Disk::mounted_at(top.join("disk"), &base.join("image.dmg"));
    fs::write(disk.0.join("kept"), "of a person").unwrap();
    remove_tree(&top);
    let left = (names(&top), fs::read_to_string(disk.0.join("kept")));
    drop(disk);
    assert_eq!(left.0, BTreeSet::from(["disk".to_owned()]));
    assert_eq!(left.1.unwrap(), "of a person");
    remove_tree(&top);
    assert!(!top.exists());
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

/// An older version took `member` away first, after its last look, and then the rest in any order. Killed in between, it left a folder that had
/// its pipe and that nobody could judge, so no kernel ever came for it.
#[test]
fn what_an_older_version_had_begun_to_remove_goes_after_a_day() {
    const HOUR: u64 = 60 * 60;
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    let begun = |name: &str, missing: &[&str], hours: u64| {
        let (folder, life) = over(&boxes, 0);
        drop(life);
        fs::write(folder.join("ready"), "").unwrap();
        for name in missing {
            fs::remove_file(folder.join(name)).unwrap();
        }
        let place = boxes.join(name);
        fs::rename(&folder, &place).unwrap();
        if let Ok(maker) = File::open(place.join("maker")) {
            let then = SystemTime::now() - Duration::from_secs(hours * HOUR);
            maker.set_modified(then).unwrap();
        }
        place
    };
    let gone = [
        begun("harness-box-pipe", &["ready", "member"], 25),
        begun("harness-box-both", &["ready", "member", "canary"], 25),
        begun("harness-box-ready", &["member"], 25),
    ];

    let young = begun("harness-box-young", &["ready", "member"], 23);
    let locked = |folder: &Path, name: &str| {
        let file = File::open(folder.join(name)).unwrap();
        file.try_lock().unwrap();
        file
    };
    let alive = begun("harness-box-alive", &["ready", "member"], 25);
    let _maker = locked(&alive, "maker");
    let looked = begun("harness-box-looked", &["ready", "member"], 25);
    let _warden = locked(&looked, "held");
    // Nobody can say who made this one, and it has no lock that could be asked.
    let unsigned = begun("harness-box-unsigned", &["ready", "member", "maker"], 25);
    // No version left this one behind, and a program of the run may still be there.
    let damaged = begun("harness-box-damaged", &["ready", "canary"], 25);
    let other = begun("documents", &["ready", "member"], 25);
    let kept = [young, alive, looked, unsigned, damaged, other];
    let before = kept.each_ref().map(|folder| names(folder));

    end_left_runs(&boxes);
    for folder in gone {
        assert!(
            !folder.exists(),
            "{}: {:?}",
            folder.display(),
            names(&folder)
        );
    }
    assert_eq!(kept.each_ref().map(|folder| names(folder)), before);
    assert!(kept.iter().all(|folder| folder.join("in/sign").exists()));
}
