//! The relay inside a Linux sandbox: `harness-sandbox-bridge PORT SOCKET READY`. The sandbox starts it, and nobody else needs
//! it.

use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let [port, socket, ready] = words.as_slice() else {
        eprintln!("usage: harness-sandbox-bridge PORT SOCKET READY");
        return ExitCode::from(2);
    };
    let Ok(port) = port.parse() else {
        eprintln!("harness-sandbox-bridge: the port is no number");
        return ExitCode::from(2);
    };
    match harness_trust::sandbox::bridge::inside(port, Path::new(socket), Path::new(ready)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("harness-sandbox-bridge: {error}");
            ExitCode::FAILURE
        }
    }
}
