//! Test program for the kill tests of the ledger. It is an example, so `cargo test` builds it and
//! `cargo build --bins` does not. Usage: `ledger-fault-probe <ledger file> <operation>`.

use harness_ledger::{FixedClock, FixedIds, Ledger};
use std::process::ExitCode;
use std::sync::Arc;

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().collect();
    let [_, path, operation] = arguments.as_slice() else {
        eprintln!("usage: ledger-fault-probe <ledger file> <operation>");
        return ExitCode::from(2);
    };
    let opened = Ledger::open(
        std::path::Path::new(path),
        Arc::new(FixedClock::new(1_798_048_800_000)),
        Arc::new(FixedIds::new()),
    );
    match (opened, operation.as_str()) {
        (Ok(_), "open") => ExitCode::SUCCESS,
        (Ok(_), _) => {
            eprintln!("unknown operation");
            ExitCode::from(2)
        }
        (Err(error), _) => {
            eprintln!("{}", error.code());
            ExitCode::from(3)
        }
    }
}
