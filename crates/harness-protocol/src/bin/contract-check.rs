//! `contract-check`: checks JSON lines from standard input and prints one result line per line.
//! Exit code 0 when the input was read, 2 when standard input could not be read.

use harness_protocol::check::run;
use std::io::{Read, Write};
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut input = Vec::new();
    if std::io::stdin().read_to_end(&mut input).is_err() {
        return ExitCode::from(2);
    }
    let mut out = String::new();
    for line in run(&input) {
        out.push_str(&line);
        out.push('\n');
    }
    if std::io::stdout().write_all(out.as_bytes()).is_err() {
        return ExitCode::from(2);
    }
    ExitCode::SUCCESS
}
