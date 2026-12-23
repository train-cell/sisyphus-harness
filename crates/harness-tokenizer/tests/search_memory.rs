//! A search looks at every model of a person. Its memory must not grow with their number, because the process that searches
//! ends at a limit, and then no model is found at all. This file has one test, so that nothing else needs memory meanwhile.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::count::{Here, Reader};
use nix::sys::resource::{UsageWho, getrusage};
use std::fs;
use tempfile::TempDir;

const MB: usize = 1 << 20;

/// The most memory that this process ever had, in megabytes.
fn most() -> usize {
    let usage = getrusage(UsageWho::RUSAGE_SELF).expect("a look");
    let unit = if cfg!(target_vendor = "apple") {
        1
    } else {
        1024
    };
    usize::try_from(usage.max_rss()).expect("a size") * unit / MB
}

#[test]
fn many_large_models_need_no_more_memory_than_a_few() {
    let root = TempDir::new().expect("a folder");
    let model = |at: usize| {
        let folder = root.path().join(format!("model{at}"));
        fs::create_dir(&folder).expect("a folder");
        folder.join("tokenizer.json")
    };
    let first = model(0);
    let text = format!(r#"{{"model":{{}},"x":"{}"}}"#, "a".repeat(40 * MB));
    fs::write(&first, text).expect("a large file");
    for at in 1..12 {
        fs::hard_link(&first, model(at)).expect("another model");
    }
    let before = most();
    let found = Here::default().search(root.path()).expect("a search");
    assert_eq!(found.models.len(), 12);
    let grown = most() - before;
    assert!(grown < 200, "{grown} MB for files of 40 MB");
}
