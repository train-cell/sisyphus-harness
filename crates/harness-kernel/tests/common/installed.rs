//! A laboratory whose installation has the kit for plugins and a Node, as a real one has.

use super::evolving::Lab;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A check starts a kernel and some thirty programs, and other tests run beside it.
const LONG: Duration = Duration::from_secs(600);

fn repository() -> PathBuf {
    let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    here.canonicalize().unwrap()
}

/// The place where the kernel of the laboratory looks for its own programs.
pub fn installation(lab: &Lab) -> PathBuf {
    lab.checkout.root.join("target")
}

/// A laboratory whose installation has the kit: a copy of its files, with the packages of this repository.
pub fn lab_with_kit() -> Lab {
    let mut lab = Lab::in_its_first_state();
    let (own, root) = (repository(), installation(&lab));
    let kit = root.join("packages/organ-sdk");
    fs::create_dir_all(&kit).unwrap();
    copy(&own.join("packages/organ-sdk/src"), &kit.join("src"));
    for name in ["node_modules", "package.json"] {
        symlink(own.join("packages/organ-sdk").join(name), kit.join(name)).unwrap();
    }
    symlink(own.join(".venv"), root.join(".venv")).unwrap();
    lab.system.wait_up_to(LONG);
    lab.owner.wait_up_to(LONG);
    lab
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}
