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
