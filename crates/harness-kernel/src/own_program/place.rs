//! The folder in which one program that judges works. The right answers of an exercise lie there meanwhile. An examiner that something
//! kills cannot take them away, and a model that works on this computer could read them in the folder for the temporary files of all
//! programs. So each has a folder in the home of the harness, which no run may read, and the kernel takes it away.

use crate::home::Home;
use crate::{lock, logs};
use harness_trust::sandbox::remove_tree;
use rand::random;
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder};
use std::io::{self, ErrorKind};
use std::mem::ManuallyDrop;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PREFIX: &str = "judge-";
/// The kernels that a program starts there have their homes in `<place>/<folder>/h`.
const HOME_BELOW: &str = "h";
/// So long the last of them may work on after its program has ended. Nobody takes a folder away in which somebody still works.
const QUIET: Duration = Duration::from_secs(90);
const PRIVATE: u32 = 0o700;
/// A judged program whose examiner was killed can go on for a moment and write while its folder goes.
const TRIES: u32 = 20;
const PAUSE: Duration = Duration::from_millis(50);

/// It goes with its last use, however that ends.
pub struct Place {
    home: Home,
    path: PathBuf,
}

impl Place {
    pub fn new(home: &Home) -> io::Result<Self> {
        let path = home
            .run_dir()
            .join(format!("{PREFIX}{:016x}", random::<u64>()));
        DirBuilder::new().mode(PRIVATE).create(&path)?;
        Ok(Self {
            home: home.clone(),
            path,
        })
    }

    /// One in the folder for temporary files. The kit for plugins starts a kernel there, and the address of a kernel has to be short. No
    /// right answer lies in it: a run that reads it finds the plugin and its own cases, and no run can write there.
    pub fn with_a_short_name(home: &Home) -> io::Result<Self> {
        Self::below(home, &std::env::temp_dir().canonicalize()?)
    }

    /// One for the judge of the code itself. The tests of the code start kernels too, some folders deeper, so also the way to it has to be
    /// short. No right answer lies in it, and no run may open the folder in which it stands.
    pub fn for_the_code(home: &Home) -> io::Result<Self> {
        Self::below(home, &shortest_folder()?)
    }

    fn below(home: &Home, folder: &Path) -> io::Result<Self> {
        let name = format!("{}{:06x}", short_prefix(home), random::<u32>() >> 8);
        let path = folder.join(name);
        DirBuilder::new().mode(PRIVATE).create(&path)?;
        Ok(Self {
            home: home.clone(),
            path,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The kernel stops, and the examiner still works there. The next start takes the folder away.
    pub fn leave(self) {
        // Only the two paths in it stay in memory, and this program is at its end.
        let _left = ManuallyDrop::new(self);
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let end = Instant::now() + QUIET;
        while has_a_kernel(&self.path) {
            if Instant::now() >= end {
                logs::line(
                    &self.home,
                    "a kernel of a check still works, so its folder stays until the next start",
                );
                return;
            }
            std::thread::sleep(PAUSE);
        }
        take_away(&self.home, &self.path);
    }
}

/// macOS gives each user a folder for temporary files whose name alone takes half of what an address may have.
fn shortest_folder() -> io::Result<PathBuf> {
    let shared = Path::new("/tmp").canonicalize();
    shared.or_else(|_| std::env::temp_dir().canonicalize())
}

/// The folders with a short name that belong to this home begin like this. Only the kernel of this home takes them away.
fn short_prefix(home: &Home) -> String {
    // The same home can be named in two ways, and the folders of both are its own.
    let root = home.root().canonicalize();
    let root = root.unwrap_or_else(|_| home.root().to_owned());
    let digest = Sha256::digest(root.as_os_str().as_bytes());
    let name: String = digest[..3]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("hk-{name}-")
}

/// Whether a kernel that a program has started there still works.
fn has_a_kernel(path: &Path) -> bool {
    let Ok(entries) = fs::read_dir(path) else {
        return false;
    };
    entries
        .flatten()
        .any(|entry| lock::is_held(&entry.path().join(HOME_BELOW).join("run")))
}

/// What a kernel has left that was killed or that did not wait. Only for the start: nobody of this kernel works yet. A program that the
/// last kernel has started can still be at its end. Its folder stays until the next start then.
pub fn sweep(home: &Home) {
    let short = std::env::temp_dir().canonicalize();
    let places = [
        (Some(home.run_dir()), PREFIX.to_owned()),
        (short.ok(), short_prefix(home)),
        // On some systems it is the same folder. Then nothing is left in it now.
        (shortest_folder().ok(), short_prefix(home)),
    ];
    for (folder, prefix) in places {
        let Some(entries) = folder.and_then(|folder| fs::read_dir(folder).ok()) else {
            continue;
        };
        for entry in entries.flatten() {
            let is_ours = entry.file_name().to_string_lossy().starts_with(&prefix)
                && entry.file_type().is_ok_and(|kind| kind.is_dir());
            if is_ours && !has_a_kernel(&entry.path()) {
                take_away(home, &entry.path());
            }
        }
    }
}

fn take_away(home: &Home, path: &Path) {
    if let Err(error) = remove(path) {
        let text = format!("a folder of the examiner is still there: {}", error.kind());
        logs::line(home, &text);
    }
}

/// A program that has just been ended can still write for a moment, so it is tried more than once.
fn remove(path: &Path) -> io::Result<()> {
    for _ in 0..TRIES {
        remove_tree(path);
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            _ => std::thread::sleep(PAUSE),
        }
    }
    Err(ErrorKind::DirectoryNotEmpty.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::Permissions;
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};

    fn left(home: &Home) -> usize {
        let entries = fs::read_dir(home.run_dir()).unwrap();
        entries
            .filter(|entry| {
                let name = entry.as_ref().unwrap().file_name();
                name.to_string_lossy().starts_with(PREFIX)
            })
            .count()
    }

    #[test]
    fn each_examiner_has_a_private_folder_that_goes_with_it() {
        let folder = tempfile::tempdir().unwrap();
        let home = Home::prepare(folder.path()).unwrap();
        let (one, other) = (Place::new(&home).unwrap(), Place::new(&home).unwrap());
        assert_ne!(one.path(), other.path());
        assert_eq!(fs::metadata(one.path()).unwrap().mode() & 0o777, PRIVATE);
        fs::write(one.path().join("expected.json"), "[42]").unwrap();
        drop(one);
        assert_eq!(left(&home), 1);
        other.leave();
        assert_eq!(left(&home), 1, "somebody still works there");
        fs::write(home.run_dir().join("other.txt"), "x").unwrap();
        sweep(&home);
        assert_eq!(left(&home), 0);
        assert!(home.run_dir().join("other.txt").exists());
    }

    #[test]
    fn a_folder_with_a_short_name_belongs_to_one_home_and_stays_as_long_as_a_kernel_works_there() {
        let folder = tempfile::tempdir().unwrap();
        let home = Home::prepare(&folder.path().join("one")).unwrap();
        let other = Home::prepare(&folder.path().join("other")).unwrap();
        let place = Place::with_a_short_name(&home).unwrap();
        let path = place.path().to_owned();
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, PRIVATE);
        // The kit makes `k-` and six letters below it, and its kernel adds `/h/run/kernel.sock`.
        let name = path.file_name().unwrap().len();
        assert!(name <= 16, "{name} letters");
        place.leave();
        sweep(&other);
        assert!(path.exists(), "it belongs to another home");

        let run = path.join("k-abcdef").join(HOME_BELOW).join("run");
        fs::create_dir_all(&run).unwrap();
        let held = lock::acquire(&run).unwrap();
        assert!(matches!(held, lock::LockOutcome::Acquired(_)));
        sweep(&home);
        assert!(path.exists(), "a kernel works there");
        drop(held);
        sweep(&home);
        assert!(!path.exists());
    }

    /// The tests of the code start kernels behind the wall of the judge, some folders deeper than the kit does. In a folder for temporary
    /// files as macOS names it for each user, none of their addresses had room.
    #[test]
    fn the_judge_of_the_code_has_room_for_the_kernels_of_its_tests() {
        let folder = tempfile::tempdir().unwrap();
        let home = Home::prepare(folder.path()).unwrap();
        let place = Place::for_the_code(&home).unwrap();
        let path = place.path().to_owned();
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, PRIVATE);
        assert_eq!(path, path.canonicalize().unwrap());
        // The names that the judge and the tests add (`python/harness_eval/core/room.py`).
        let deepest = path
            .join("room/candidate/tmp/hk-abcdefgh/home")
            .join("run/kernel.sock");
        assert!(deepest.as_os_str().len() <= 103, "{}", deepest.display());
        place.leave();
        sweep(&home);
        assert!(!path.exists(), "the next start finds it");
    }

    #[test]
    fn a_closed_folder_goes_too_and_nothing_behind_a_link() {
        let folder = tempfile::tempdir().unwrap();
        let home = Home::prepare(&folder.path().join("home")).unwrap();
        let outside = folder.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("of-somebody.txt"), "x").unwrap();
        fs::set_permissions(&outside, Permissions::from_mode(0o500)).unwrap();
        let place = Place::new(&home).unwrap();
        let closed = place.path().join("work/closed");
        fs::create_dir_all(&closed).unwrap();
        fs::write(closed.join("expected.json"), "[42]").unwrap();
        symlink(&outside, place.path().join("work/link")).unwrap();
        fs::set_permissions(&closed, Permissions::from_mode(0o000)).unwrap();
        drop(place);
        assert_eq!(left(&home), 0);
        assert!(outside.join("of-somebody.txt").exists());
        assert_eq!(fs::metadata(&outside).unwrap().mode() & 0o777, 0o500);
        fs::set_permissions(&outside, Permissions::from_mode(PRIVATE)).unwrap();
    }

    /// A program that is judged can have made them, and no kernel may end because of that.
    #[test]
    fn folders_in_each_other_without_an_end_go_too() {
        let folder = tempfile::tempdir().unwrap();
        let home = Home::prepare(folder.path()).unwrap();
        let place = Place::new(&home).unwrap();
        let (whole, next) = (place.path().join("work"), place.path().join("next"));
        fs::create_dir(&whole).unwrap();
        for _ in 0..20_000 {
            fs::create_dir(&next).unwrap();
            fs::rename(&whole, next.join("work")).unwrap();
            fs::rename(&next, &whole).unwrap();
        }
        drop(place);
        assert_eq!(left(&home), 0);
    }
}
