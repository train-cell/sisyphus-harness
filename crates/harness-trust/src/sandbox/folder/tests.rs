//! Who adopts a folder sends SIGKILL to everybody that its files name, and removes it. So a folder that somebody else made is none.

use super::*;
use nix::sys::stat::Mode;
use nix::unistd::mkfifo;
use std::os::unix::fs::symlink;
use std::time::Instant;

/// The folder of a run whose kernel is gone. Nothing removes it but this test.
struct Left {
    top: PathBuf,
}

impl Left {
    fn new() -> Self {
        let folder = PrivateFolder::new().unwrap();
        mkfifo(&folder.life(), Mode::S_IRUSR | Mode::S_IWUSR).unwrap();
        folder.leave();
        Self {
            top: folder.top().to_path_buf(),
        }
    }

    /// Puts something else in the place of a file, and gives the place of the old one.
    fn other(&self, name: &str) -> (PathBuf, PathBuf) {
        let (place, old) = (self.top.join(name), self.top.join("old"));
        fs::rename(&place, &old).unwrap();
        (place, old)
    }
}

impl Drop for Left {
    fn drop(&mut self) {
        // intentionally ignored: a test may have let the folder go, and what stays lies in the folder for temporary files.
        let _ = fs::remove_dir_all(&self.top);
    }
}

#[test]
fn only_a_folder_that_a_kernel_has_made_is_adopted() {
    let left = Left::new();
    // Nobody else looks into it either.
    let mode = fs::metadata(&left.top).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
    let adopted = PrivateFolder::adopt(&left.top).unwrap();
    assert!(adopted.is_whole());
    drop(adopted);
    assert!(!left.top.exists());

    type Change = fn(&Left);
    let cases: [(&str, Change); 15] = [
        ("canary is a link", |left| {
            let (place, old) = left.other("canary");
            symlink(old, place).unwrap();
        }),
        ("member is a link", |left| {
            let (place, old) = left.other("member");
            symlink(old, place).unwrap();
        }),
        ("held is a link", |left| {
            let (place, old) = left.other("held");
            symlink(old, place).unwrap();
        }),
        ("canary has two names", |left| {
            fs::hard_link(left.top.join("canary"), left.top.join("two")).unwrap();
        }),
        ("member has two names", |left| {
            fs::hard_link(left.top.join("member"), left.top.join("two")).unwrap();
        }),
        ("held has two names", |left| {
            fs::hard_link(left.top.join("held"), left.top.join("two")).unwrap();
        }),
        ("member is a pipe", |left| {
            mkfifo(&left.other("member").0, Mode::S_IRUSR).unwrap();
        }),
        ("held is a pipe", |left| {
            mkfifo(&left.other("held").0, Mode::S_IRUSR).unwrap();
        }),
        ("canary is a folder", |left| {
            fs::create_dir(left.other("canary").0).unwrap();
        }),
        ("no pipe", |left| {
            left.other("life");
        }),
        ("the pipe is a file", |left| {
            fs::write(left.other("life").0, "").unwrap();
        }),
        ("the pipe is a link", |left| {
            let (place, old) = left.other("life");
            symlink(old, place).unwrap();
        }),
        ("no moment", |left| {
            fs::write(left.top.join("held"), "").unwrap();
        }),
        ("a moment before all others", |left| {
            fs::write(left.top.join("held"), "-1").unwrap();
        }),
        ("open for others", |left| {
            fs::set_permissions(&left.top, fs::Permissions::from_mode(0o770)).unwrap();
        }),
    ];
    for (what, change) in cases {
        let left = Left::new();
        change(&left);
        let refused = PrivateFolder::adopt(&left.top).err();
        let code = refused.map(|error| error.code());
        assert_eq!(code, Some(Code::SandboxSpec), "{what}");
        assert!(left.top.join("in/sign").exists(), "{what}: it was removed");
    }
}

#[test]
fn a_folder_with_another_name_or_behind_a_link_is_not_adopted() {
    let left = Left::new();
    let elsewhere = tempfile::tempdir().unwrap();
    let elsewhere = elsewhere.path().canonicalize().unwrap();
    let link = elsewhere.join(format!("{PREFIX}link"));
    symlink(&left.top, &link).unwrap();
    PrivateFolder::adopt(&link).unwrap_err();
    let named = elsewhere.join("box");
    fs::rename(&left.top, &named).unwrap();
    PrivateFolder::adopt(&named).unwrap_err();
    assert!(named.join("in/sign").exists());
}

/// The next kernel must see that the program that made a folder still runs.
#[test]
fn a_folder_is_held_by_its_maker_as_long_as_it_lives() {
    let folder = PrivateFolder::new().unwrap();
    let maker = fs::File::open(folder.top().join("maker")).unwrap();
    maker.try_lock().unwrap_err();
    folder.leave();
    let top = folder.top().to_path_buf();
    drop(folder);
    // A program that another test starts at this moment holds a copy of every open file until its own code runs.
    let until = Instant::now() + Duration::from_secs(20);
    while let Err(error) = maker.try_lock() {
        assert!(Instant::now() < until, "{error}");
        std::thread::sleep(Duration::from_millis(5));
    }
    fs::remove_dir_all(top).unwrap();
}

/// A link to a file that anybody may write would make a member of every program in some other sandbox.
#[test]
fn a_file_that_becomes_a_link_later_ends_the_work() {
    for name in ["canary", "member"] {
        let left = Left::new();
        let folder = PrivateFolder::adopt(&left.top).unwrap();
        let (place, old) = left.other(name);
        symlink(old, place).unwrap();
        assert!(!folder.is_whole(), "{name}");
    }
}

/// The name of a folder says nothing about who has made it. One that took the place of the old one belongs to somebody else.
#[test]
fn another_folder_with_the_same_name_is_not_removed() {
    let (first, second) = (PrivateFolder::new().unwrap(), Left::new());
    let place = first.top().to_path_buf();
    // It goes also when this test fails.
    let moved = Left {
        top: place.with_extension("moved"),
    };
    fs::rename(&place, &moved.top).unwrap();
    fs::rename(&second.top, &place).unwrap();
    assert!(!first.is_whole());
    drop(first);
    assert!(place.join("in/sign").exists() && place.join("member").exists());
    fs::remove_dir_all(place).unwrap();
}

/// Whoever removes a folder can be killed in the middle of it. Then the next kernel goes on, whatever is left. Before, only the lock of the
/// run was left now and then, and such a folder stayed for good.
#[test]
fn a_folder_of_which_only_a_part_is_left_goes_with_the_next_kernel() {
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    for is_ready in [true, false] {
        let mut removed = 0;
        loop {
            let left = Left::new();
            if is_ready {
                fs::write(left.top.join("ready"), "").unwrap();
            }
            let place = boxes.join(left.top.file_name().unwrap());
            fs::rename(&left.top, &place).unwrap();
            let names = order(&place);
            assert_eq!(names.len(), fs::read_dir(&place).unwrap().count());
            names[..removed].iter().for_each(|path| remove_one(path));
            // Without the canary everybody could look like a program of this run.
            assert!(place.join("canary").exists() || !place.join("member").exists());
            grow_old(&place);
            super::super::warden::end_left_runs(&boxes);
            // A program that another test starts at this moment holds a copy of every open file until its own code runs.
            let until = Instant::now() + Duration::from_secs(20);
            while place.exists() {
                assert!(Instant::now() < until, "after {removed} of {names:?}");
                std::thread::sleep(Duration::from_millis(5));
                super::super::warden::end_left_runs(&boxes);
            }
            removed += 1;
            if removed > names.len() {
                break;
            }
        }
        assert_eq!(removed, 7 + usize::from(is_ready));
    }
}

/// What a kernel sees that comes some time after the one that was killed.
fn grow_old(top: &Path) {
    let then = std::time::SystemTime::now() - FIRST_STEP * 2;
    for path in [top.join(MAKER), top.to_path_buf()] {
        if let Ok(file) = File::open(path) {
            file.set_modified(then).unwrap();
        }
    }
}

/// A program that has just made its folder has no file in it yet.
#[test]
fn an_empty_folder_goes_only_when_it_is_old_and_private() {
    let boxes = tempfile::tempdir().unwrap();
    let boxes = boxes.path().canonicalize().unwrap();
    let made = |name: &str, mode: u32| {
        let place = boxes.join(name);
        fs::create_dir(&place).unwrap();
        fs::set_permissions(&place, fs::Permissions::from_mode(mode)).unwrap();
        place
    };
    let young = made("harness-box-young", 0o700);
    let [old, other, open, full] = [
        ("harness-box-old", 0o700),
        ("documents", 0o700),
        ("harness-box-open", 0o777),
        ("harness-box-full", 0o700),
    ]
    .map(|(name, mode)| made(name, mode));
    fs::write(full.join("notes"), "of somebody else").unwrap();
    for place in [&old, &other, &open, &full] {
        grow_old(place);
    }
    super::super::warden::end_left_runs(&boxes);
    assert!(!old.exists());
    for place in [young, other, open, full.join("notes")] {
        assert!(place.exists(), "{}", place.display());
    }
}
