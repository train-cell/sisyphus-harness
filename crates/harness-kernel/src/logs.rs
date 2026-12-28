//! The kernel log in `logs/kernel.log`. A line names an event, never a token, a nonce or a MAC.

use crate::home::Home;
use std::fs::OpenOptions;
use std::io::Write;

/// Appends one line. A log that cannot be written is reported on stderr: the kernel keeps running, also when stderr takes no line either.
pub fn line(home: &Home, text: &str) {
    let path = home.logs_dir().join("kernel.log");
    let written = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| writeln!(file, "{text}"));
    if let Err(error) = written {
        say(&format!("the log could not be written: {error}"));
    }
}

/// Says a line on stderr while the kernel goes on. A client that starts the kernel gives it a file there, and on a full disk a file takes no line:
/// `eprintln!` would end the thread then.
pub fn say(text: &str) {
    // intentionally ignored: there is no third place where somebody could hear it
    let _ = writeln!(std::io::stderr(), "harness-kernel: {text}");
}
