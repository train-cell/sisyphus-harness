//! What a put leaves behind when the folder of the blobs itself refuses it: nothing that a later call or a person has to clean up.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;

use common::{Env, options, sha256_hex};
use harness_store::{BlobIndex, StoreError};

const TEXTS: [&[u8]; 3] = ["πρώτο".as_bytes(), b"second", b"third"];

fn names(env: &Env) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(env.root.join("blobs"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// A folder stands where one of the files should be, so that file gets no name, and the folder cannot be removed as a file.
#[test]
fn a_content_that_gets_no_name_takes_the_others_with_it() {
    for blocked in TEXTS {
        let env = Env::new();
        let store = env.store();
        let name = sha256_hex(blocked);
        fs::create_dir(env.root.join("blobs").join(&name)).unwrap();
        let refused = store
            .blobs
            .put_all_with(&TEXTS, &options("home", 1024), |_| Ok::<(), StoreError>(()));
        assert!(refused.is_err());
        assert_eq!(names(&env), [name], "nothing else is left");
    }
}

/// A folder that cannot be read cannot be flushed. The files would be there now and perhaps not after a loss of power, so no row
/// may name them.
#[test]
fn a_folder_that_cannot_be_flushed_keeps_no_row_and_no_file() {
    let env = Env::new();
    let store = env.store();
    let folder = env.root.join("blobs");
    fs::set_permissions(&folder, Permissions::from_mode(0o300)).unwrap();
    let mut asked = false;
    let refused = store
        .blobs
        .put_all_with(&TEXTS, &options("home", 1024), |_| {
            asked = true;
            Ok::<(), StoreError>(())
        });
    fs::set_permissions(&folder, Permissions::from_mode(0o700)).unwrap();
    assert!(refused.is_err());
    assert!(!asked, "no row is written before the flush");
    assert_eq!(names(&env), Vec::<String>::new());
    for text in TEXTS {
        assert!(env.index.get_blob(&sha256_hex(text)).unwrap().is_none());
    }
}
