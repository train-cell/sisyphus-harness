//! A process that the kill tests start with a fault point set in `HARNESS_FAULT`. It does one store
//! operation. The tests expect it to die with SIGKILL at the point, then check the store themselves.
//!
//! Usage:
//!   store-probe <store-root> put <project> <input-file>
//!   store-probe <store-root> promote <artifact-id> <digest>
//!   store-probe <store-root> rollback <artifact-id> <digest>
//!   store-probe <store-root> withdraw <artifact-id>
//!   store-probe <store-root> disable <artifact-id>
//!   store-probe <store-root> enable <artifact-id>
//!   store-probe <store-root> reclaim <index-log> <now-unix> <grace-seconds>
//!
//! `reclaim` uses a log index, so the rows it takes stay taken after a crash. The other commands use a
//! memory index and the system clock.
//!
//! Exit status: 0 when the operation finished, 2 for bad arguments, 3 when the store refused.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use harness_store::{
    Deps, FixedClock, MemoryBlobIndex, PutOptions, RandomIds, RetentionClass, Store, SystemClock,
};

// The probe uses the same file journal and log index as the kill tests. The files live with the tests.
#[path = "../../tests/common/file_index.rs"]
mod file_index;
#[path = "../../tests/common/file_journal.rs"]
mod file_journal;

use file_index::FileBlobIndex;
use file_journal::FileJournal;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: store-probe <store-root> put|promote|rollback|withdraw|reclaim ...");
        return ExitCode::from(2);
    }
    let root = PathBuf::from(&args[1]);
    let deps = match open_deps(&root, &args) {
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
        ("withdraw", 4) => store
            .artifacts
            .withdraw(&args[3])
            .map(|_| ())
            .map_err(|error| error.code().as_str().to_string()),
        ("disable", 4) => store
            .artifacts
            .disable(&args[3])
            .map(|_| ())
            .map_err(|error| error.code().as_str().to_string()),
        ("enable", 4) => store
            .artifacts
            .enable(&args[3])
            .map_err(|error| error.code().as_str().to_string()),
        ("reclaim", 6) => match args[5].parse::<i64>() {
            Ok(grace) => store
                .blobs
                .reclaim(grace)
                .map(|_| ())
                .map_err(|error| error.code().as_str().to_string()),
            Err(_) => return ExitCode::from(2),
        },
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

/// The dependencies for one command. `reclaim` gets a log index and the time it was given.
fn open_deps(root: &Path, args: &[String]) -> Result<Deps, ExitCode> {
    let journal = FileJournal::open(root.join("journal.jsonl")).map_err(|error| {
        eprintln!("journal refused: {}", error.code().as_str());
        ExitCode::from(3)
    })?;
    if args[2] == "reclaim" {
        let now = args
            .get(4)
            .and_then(|text| text.parse::<i64>().ok())
            .ok_or(ExitCode::from(2))?;
        let index = FileBlobIndex::open(PathBuf::from(&args[3])).map_err(|error| {
            eprintln!("index refused: {}", error.code().as_str());
            ExitCode::from(3)
        })?;
        return Ok(Deps {
            clock: Arc::new(FixedClock::new(now)),
            ids: Arc::new(RandomIds),
            journal: Arc::new(journal),
            blob_index: Arc::new(index),
        });
    }
    Ok(Deps {
        clock: Arc::new(SystemClock),
        ids: Arc::new(RandomIds),
        journal: Arc::new(journal),
        blob_index: Arc::new(MemoryBlobIndex::default()),
    })
}

fn put(store: &Store, project: &str, input: &Path) -> Result<(), String> {
    let file = File::open(input).map_err(|_| "input".to_string())?;
    let options = PutOptions {
        project,
        retention: RetentionClass::Session,
        limit: 1024 * 1024,
    };
    store
        .blobs
        .put(file, &options)
        .map(|_| ())
        .map_err(|error| error.code().as_str().to_string())
}
