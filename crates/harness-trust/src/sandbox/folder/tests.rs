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
