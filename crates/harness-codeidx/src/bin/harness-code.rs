//! `harness-code FOLDER`: answers questions about the code of a project (see `harness_codeidx::Desk`). The kernel starts it in the
//! sandbox.

use harness_codeidx::Desk;
use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut words = std::env::args_os().skip(1);
    let (Some(root), None) = (words.next(), words.next()) else {
        eprintln!("usage: harness-code FOLDER");
        return ExitCode::from(2);
    };
    let serve = |root: PathBuf| Desk::new(root).serve(io::stdin().lock(), io::stdout().lock());
    match PathBuf::from(root).canonicalize().and_then(serve) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("harness-code: {error}");
            ExitCode::FAILURE
        }
    }
}
