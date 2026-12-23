//! A process that the kill tests start with a fault point set in `HARNESS_FAULT`. It does one store
//! operation. The tests expect it to die with SIGKILL at the point, then run `recover()` themselves.
//!
//! Usage:
//!   store-probe <store-root> put <project> <input-file>
//!   store-probe <store-root> promote <artifact-id> <digest>
//!   store-probe <store-root> rollback <artifact-id> <digest>
//!
//! Exit status: 0 when the operation finished, 2 for bad arguments, 3 when the store refused.

use std::fs::File;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use harness_store::{
    Deps, MemoryBlobIndex, PutOptions, RandomIds, RetentionClass, Store, SystemClock,
};

// The probe uses the same file journal as the kill tests. The file lives with the tests.
#[path = "../../tests/common/file_journal.rs"]
mod file_journal;

use file_journal::FileJournal;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: store-probe <store-root> put|promote|rollback ...");
        return ExitCode::from(2);
    }
    let root = PathBuf::from(&args[1]);
    let deps = match open_deps(&root) {
        Ok(deps) => deps,
        Err(code) => return code,
    };
    let store = match Store::open(&root, deps) {
        Ok(store) => store,
        Err(error) => {
            eprintln!("open refused: {}", error.code().as_str());
            return ExitCode::from(3);
        }
    };
    let outcome = match (args[2].as_str(), args.len()) {
        ("put", 5) => put(&store, &args[3], &PathBuf::from(&args[4])),
        ("promote", 5) => store
            .artifacts
            .promote(&args[3], &args[4])
            .map(|_| ())
            .map_err(|error| error.code().as_str().to_string()),
        ("rollback", 5) => store
            .artifacts
            .rollback(&args[3], &args[4])
            .map(|_| ())
            .map_err(|error| error.code().as_str().to_string()),
        _ => return ExitCode::from(2),
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(code) => {
            eprintln!("refused: {code}");
            ExitCode::from(3)
        }
    }
}

fn open_deps(root: &std::path::Path) -> Result<Deps, ExitCode> {
    let journal = FileJournal::open(root.join("journal.jsonl")).map_err(|error| {
        eprintln!("journal refused: {}", error.code().as_str());
        ExitCode::from(3)
    })?;
    Ok(Deps {
        clock: Arc::new(SystemClock),
        ids: Arc::new(RandomIds),
        journal: Arc::new(journal),
        blob_index: Arc::new(MemoryBlobIndex::default()),
    })
}

fn put(store: &Store, project: &str, input: &std::path::Path) -> Result<(), String> {
    let file = File::open(input).map_err(|_| "input".to_string())?;
    let options = PutOptions {
        project,
        retention: RetentionClass::Artifact,
        limit: 1024 * 1024,
    };
    store
        .blobs
        .put(file, &options)
        .map(|_| ())
        .map_err(|error| error.code().as_str().to_string())
}
