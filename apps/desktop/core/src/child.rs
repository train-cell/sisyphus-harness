//! The child: the real `web` command started the way the window starts it, and the strict reading of the lines it answers with.
use crate::address::{AddressError, Origin, child_origin};
use serde_json::{Map, Value};
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

/// The longest line the window reads from the child. A longer one is a fault, not an answer.
pub const MAX_LINE: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Start {
    pub origin: Origin,
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChildError {
    Malformed,
    TooLong,
    BadCode,
    Address(AddressError),
    Refused { code: String, exit_code: i64 },
    Silent,
    Io(String),
}

/// The first answer of the child: `{"url": "<its address>"}`, and `"code"` when the page was asked for one. An error is its own line.
pub fn read_start(line: &str) -> Result<Start, ChildError> {
    let object = object_of(line)?;
    if let Some(error) = object.get("error") {
        return if object.len() == 1 {
            Err(refused(error))
        } else {
            Err(ChildError::Malformed)
        };
    }
    if object.keys().any(|key| key != "url" && key != "code") {
        return Err(ChildError::Malformed);
    }
    let url = object
        .get("url")
        .and_then(Value::as_str)
        .ok_or(ChildError::Malformed)?;
    let origin = child_origin(url).map_err(ChildError::Address)?;
    let code = object.get("code").map(code_of).transpose()?;
    Ok(Start { origin, code })
}

/// One more code, on one line of its own: `{"code": "<code>"}` and nothing else.
pub fn read_code(line: &str) -> Result<String, ChildError> {
    let object = object_of(line)?;
    if object.len() != 1 {
        return Err(ChildError::Malformed);
    }
    match object.get("code") {
        Some(value) => code_of(value),
        None => Err(ChildError::Malformed),
    }
}

fn object_of(line: &str) -> Result<Map<String, Value>, ChildError> {
    if line.len() > MAX_LINE {
        return Err(ChildError::TooLong);
    }
    match serde_json::from_str::<Value>(line) {
        Ok(Value::Object(object)) => Ok(object),
        _ => Err(ChildError::Malformed),
    }
}

fn refused(error: &Value) -> ChildError {
    let code = error.get("code").and_then(Value::as_str);
    let exit_code = error.get("exit_code").and_then(Value::as_i64);
    match (code, exit_code) {
        (Some(code), Some(exit_code)) => ChildError::Refused {
            code: code.to_string(),
            exit_code,
        },
        _ => ChildError::Malformed,
    }
}

/// A code is four characters, a hyphen and four more, each one a capital letter or a digit: the form of the terminal.
fn code_of(value: &Value) -> Result<String, ChildError> {
    match value.as_str() {
        Some(text) if is_code(text) => Ok(text.to_string()),
        _ => Err(ChildError::BadCode),
    }
}

fn is_code(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 9
        && bytes[4] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || byte.is_ascii_uppercase() || byte.is_ascii_digit())
}

#[derive(Debug, Clone)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: Vec<(OsString, OsString)>,
}

/// A running child that answers with lines. Dropping it ends the child when it still runs, because the child is ours.
pub struct Web {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<io::Result<String>>,
    start: Start,
}

impl Web {
    pub fn start(launch: &Launch, timeout: Duration) -> Result<Web, ChildError> {
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .current_dir(&launch.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in &launch.env {
            command.env(key, value);
        }
        let mut child = command
            .spawn()
            .map_err(|error| ChildError::Io(error.to_string()))?;
        let stdin = child.stdin.take();
        let Some(stdout) = child.stdout.take() else {
            // intentionally ignored: the child is ours and is ended here because it cannot be read, so a failure to end it changes nothing
            let _ = child.kill();
            // intentionally ignored: the same child, ended above; its status is not needed for the error that is returned
            let _ = child.wait();
            return Err(ChildError::Io("the child has no stdout".to_string()));
        };
        let (sender, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        match recv(&lines, timeout).and_then(|line| read_start(&line)) {
            Ok(start) => Ok(Web {
                child,
                stdin,
                lines,
                start,
            }),
            Err(error) => {
                // intentionally ignored: the child did not answer as it should, so it is ended; the error that is returned is the reason
                let _ = child.kill();
                // intentionally ignored: the same child, ended above; its status is not needed for the error that is returned
                let _ = child.wait();
                Err(error)
            }
        }
    }

    pub fn start_line(&self) -> &Start {
        &self.start
    }

    /// Asks for one more code: one line on stdin, one line back.
    pub fn next_code(&mut self, timeout: Duration) -> Result<String, ChildError> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| ChildError::Io("the stdin of the child is closed".to_string()))?;
        stdin
            .write_all(b"\n")
            .and_then(|()| stdin.flush())
            .map_err(|error| ChildError::Io(error.to_string()))?;
        let line = recv(&self.lines, timeout)?;
        read_code(&line)
    }

    /// Closing stdin is the end the child sees: with `--stop-when-stdin-closes` it ends by itself.
    pub fn close_stdin(&mut self) {
        self.stdin = None;
    }

    pub fn wait(&mut self, timeout: Duration) -> Option<ExitStatus> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Some(status);
            }
            if Instant::now() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    pub fn kill(&mut self) -> io::Result<()> {
        self.child.kill()
    }
}

impl Drop for Web {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            // intentionally ignored: the child is ours and still runs; at the end of the window nothing more can be done about a failure here
            let _ = self.child.kill();
            // intentionally ignored: the same child, ended above; its status is not needed at the end of the window
            let _ = self.child.wait();
        }
    }
}

fn recv(lines: &Receiver<io::Result<String>>, timeout: Duration) -> Result<String, ChildError> {
    match lines.recv_timeout(timeout) {
        Ok(Ok(line)) if line.len() > MAX_LINE => Err(ChildError::TooLong),
        Ok(Ok(line)) => Ok(line),
        Ok(Err(error)) => Err(ChildError::Io(error.to_string())),
        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => Err(ChildError::Silent),
    }
}
