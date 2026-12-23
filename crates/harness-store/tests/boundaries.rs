//! The store's borders: no dependency on the ledger, and no knowledge of the kill switch.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::Path;

fn sources(dir: &Path, found: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("folder") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            found.push(fs::read_to_string(&path).expect("source"));
        }
    }
}

/// Like `sources`, but skips the binaries under `src/bin`.
fn library_sources(dir: &Path, found: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("folder") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name == "bin") {
                continue;
            }
            library_sources(&path, found);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            found.push(fs::read_to_string(&path).expect("source"));
        }
    }
}

#[test]
fn store_does_not_depend_on_the_ledger_and_knows_no_switch() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let manifest = fs::read_to_string(root.join("Cargo.toml")).expect("manifest");
    assert!(
        !manifest.contains("harness-ledger"),
        "the store must not depend on the ledger"
    );

    let mut texts = Vec::new();
    sources(&root.join("src"), &mut texts);
    assert!(!texts.is_empty(), "the sources are read");
    for text in &texts {
        let lower = text.to_lowercase();
        assert!(
            !lower.contains("kill switch"),
            "the store knows nothing of the kill switch"
        );
        assert!(
            !lower.contains("killswitch"),
            "the store knows nothing of the kill switch"
        );
        assert!(
            !lower.contains("harness_ledger"),
            "the store does not use the ledger crate"
        );
    }
}

#[test]
fn the_library_offers_no_file_journal_and_names_use_the_unicode_crate() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(
        !root.join("src/journal_file.rs").exists(),
        "the file journal is outside the library"
    );
    assert!(
        !root.join("src/names_table.rs").exists(),
        "names use the unicode-normalization crate"
    );
    let mut texts = Vec::new();
    // The probe under src/bin may use the file journal; the library may not.
    library_sources(&root.join("src"), &mut texts);
    assert!(!texts.is_empty(), "the library sources are read");
    for text in &texts {
        assert!(
            !text.contains("FileJournal"),
            "the library names no file journal"
        );
    }
    let names = fs::read_to_string(root.join("src/names.rs")).expect("names module");
    assert!(
        names.contains("unicode_normalization"),
        "names are compared with the Unicode crate"
    );
}

#[test]
fn the_crate_docs_say_only_the_kernel_opens_a_store() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let lib = fs::read_to_string(root.join("src/lib.rs")).expect("crate docs");
    assert!(
        lib.to_lowercase()
            .contains("the kernel is the only process that opens a store"),
        "the crate docs must say who opens a store"
    );
}
