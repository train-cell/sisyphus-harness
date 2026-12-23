//! The kernel log in `logs/kernel.log`. A line names an event, never a token, a nonce or a MAC.

use crate::home::Home;
use std::fs::OpenOptions;
use std::io::Write;

/// Appends one line. A log that cannot be written is reported on stderr: the kernel keeps running.
pub fn line(home: &Home, text: &str) {
    let path = home.logs_dir().join("kernel.log");
    let written = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| writeln!(file, "{text}"));
    if let Err(error) = written {
        eprintln!("harness-kernel: the log could not be written: {error}");
    }
}
