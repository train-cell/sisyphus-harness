//! A second start finds a running kernel: it asks the running one for its version over the socket and reports
//! whether the two speak the same protocol major (decision 0002, "$APP_HOME").

use crate::line::{LineReader, Next};
use crate::session::MAX_LINE;
use harness_protocol::version::PROTOCOL_VERSION;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

/// What the running kernel said about itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Attached {
    /// Same protocol major: the running instance is fine to use.
    Compatible { server_version: String },
    /// Another protocol major, or a refusal of ours: a version conflict.
    Conflict { reason: String },
}

/// How long a second start waits for the running kernel to open its socket.
const CONNECT_WAIT: Duration = Duration::from_secs(5);

/// Connects, handshakes without a token and reads the answer. The socket may not be open yet, so the
/// connection is retried for a few seconds.
pub fn attach(socket: &Path) -> io::Result<Attached> {
    let deadline = Instant::now() + CONNECT_WAIT;
    let stream = loop {
        match UnixStream::connect(socket) {
            Ok(stream) => break stream,
            Err(error) if Instant::now() < deadline => {
                let _ = error;
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => return Err(error),
        }
    };
    stream.set_read_timeout(Some(CONNECT_WAIT))?;
    stream.set_write_timeout(Some(CONNECT_WAIT))?;
    let request = json!({
        "jsonrpc": "2.0",
        "id": "attach-1",
        "method": "kernel.handshake",
        "params": {
            "protocol": {"major": PROTOCOL_VERSION.major, "minor": PROTOCOL_VERSION.minor},
            "client_name": "harness-kernel",
            "client_version": env!("CARGO_PKG_VERSION"),
            "capabilities": [],
        },
    });
    let mut writer = stream.try_clone()?;
    writer.write_all(format!("{request}\n").as_bytes())?;
    writer.flush()?;
    let mut reader = LineReader::new(stream);
    let line = match reader.next_line(MAX_LINE)? {
        Next::Line(bytes) => bytes,
        Next::Idle => {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "no answer from the running kernel",
            ));
        }
        Next::TooLong | Next::Closed => {
            return Err(io::Error::other("the running kernel closed the connection"));
        }
    };
    let answer: Value = serde_json::from_slice(&line).map_err(io::Error::other)?;
    if let Some(result) = answer.get("result") {
        let major = result["protocol"]["major"].as_u64().unwrap_or(0);
        let server_version = result["server_version"]
            .as_str()
            .unwrap_or("unknown")
            .to_owned();
        return Ok(if major == u64::from(PROTOCOL_VERSION.major) {
            Attached::Compatible { server_version }
        } else {
            Attached::Conflict {
                reason: format!("the running instance speaks protocol major {major}"),
            }
        });
    }
    let message = answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("an error")
        .to_owned();
    Ok(Attached::Conflict {
        reason: format!("the running instance refused the protocol: {message}"),
    })
}
