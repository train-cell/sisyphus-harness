//! The child: the real `web` command started the way the window starts it, and the strict reading of the lines it answers with.
use crate::address::{AddressError, Origin, child_origin};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Map, Value};
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

/// The longest line the window reads from the child. A longer one is a fault, not an answer.
pub const MAX_LINE: usize = 4096;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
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
    Refused {
        code: String,
        exit_code: i64,
    },
    Silent,
    /// The person has quit while the child was still on its way.
    GivenUp,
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

/// Whether the person has quit. Whoever waits for the child or for its server looks here, so that nobody waits for a window that is closed.
#[derive(Debug, Clone, Default)]
pub struct Ending(Arc<AtomicBool>);

impl Ending {
    /// One that begins by itself after so long, for a start that nobody sits in front of.
    pub fn after(limit: Duration) -> Ending {
        let ending = Ending::default();
        let later = ending.clone();
        thread::spawn(move || {
            thread::sleep(limit);
            later.begin();
        });
        ending
    }

    pub fn begin(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn has_begun(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: Vec<(OsString, OsString)>,
    pub ending: Ending,
}

impl Launch {
    /// The command `web` of `program`, as the window needs it: a free port, its answers as lines, and its end with the window.
    pub fn web(program: &Path, folder: &Path, app_home: &Path) -> Launch {
        let words = [
            "web",
            "--port",
            "0",
            "--json",
            "--print-code",
            "--stop-when-stdin-closes",
        ];
        Launch {
            program: program.to_path_buf(),
            args: words.iter().map(OsString::from).collect(),
            cwd: folder.to_path_buf(),
            env: vec![(OsString::from("APP_HOME"), app_home.as_os_str().to_owned())],
            ending: Ending::default(),
        }
    }
}

/// So long the child has for its own end when its stdin is closed. It says goodbye to its browsers and looks at what goes on.
const OWN_END: Duration = Duration::from_secs(5);
/// And so long after it was asked with a signal.
const ASKED_END: Duration = Duration::from_secs(2);

/// So many lines wait for the window. One is the answer to a question, and a child that says more than it was asked has to wait itself.
const MOST_WAITING: usize = 4;
/// So often a wait looks whether the person has quit.
const STEP: Duration = Duration::from_millis(100);

/// A running child that answers with lines. Dropping it ends the child when it still runs, because the child is ours.
pub struct Web {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Result<String, ChildError>>,
    start: Start,
    ending: Ending,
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
        let (sender, lines) = mpsc::sync_channel(MOST_WAITING);
        thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            loop {
                let line = one_line(&mut stdout);
                let is_last = !matches!(line, Ok(Some(_)));
                // intentionally ignored: when nobody listens any more, the window has closed, and this thread ends with it
                let is_heard = line
                    .transpose()
                    .is_none_or(|line| sender.send(line).is_ok());
                if is_last || !is_heard {
                    break;
                }
            }
        });
        // From here on the child ends in its own way whatever comes: `Web` is dropped.
        let mut web = Web {
            child,
            stdin,
            lines,
            start: Start::default(),
            ending: launch.ending.clone(),
        };
        web.start = web.recv(timeout).and_then(|line| read_start(&line))?;
        Ok(web)
    }

    pub fn start_line(&self) -> &Start {
        &self.start
    }

    /// Asks for one more code: one line on stdin, one line back.
    pub fn next_code(&mut self, timeout: Duration) -> Result<String, ChildError> {
        // An answer that came too late for an earlier question is a code that is worth nothing any more.
        // Only so many are taken away, because a child that never stops talking would always have one more.
        for _ in 0..=MOST_WAITING {
            if self.lines.try_recv().is_err() {
                break;
            }
        }
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| ChildError::Io("the stdin of the child is closed".to_string()))?;
        stdin
            .write_all(b"\n")
            .and_then(|()| stdin.flush())
            .map_err(|error| ChildError::Io(error.to_string()))?;
        let line = self.recv(timeout)?;
        read_code(&line)
    }

    fn recv(&self, timeout: Duration) -> Result<String, ChildError> {
        let deadline = Instant::now() + timeout;
        loop {
            if self.ending.has_begun() {
                return Err(ChildError::GivenUp);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            match self.lines.recv_timeout(left.min(STEP)) {
                Ok(line) => return line,
                Err(RecvTimeoutError::Timeout) if left > STEP => {}
                Err(_) => return Err(ChildError::Silent),
            }
        }
    }

    pub fn is_running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Ends the child the way that leaves it the most: the end of its stdin, then a signal to exactly this process, then the hard one.
    pub fn end(&mut self) -> Option<ExitStatus> {
        self.close_stdin();
        if let Some(status) = self.wait(OWN_END) {
            return Some(status);
        }
        if let Ok(pid) = i32::try_from(self.child.id()) {
            // intentionally ignored: nobody has waited for this child, so the number is still its own; one that has just ended is what this wants
            let _ = kill(Pid::from_raw(pid), Signal::SIGTERM);
        }
        if let Some(status) = self.wait(ASKED_END) {
            return Some(status);
        }
        // intentionally ignored: the same child; whether it ended by itself in between makes no difference
        let _ = self.child.kill();
        self.child.wait().ok()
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
        if self.is_running() {
            self.end();
        }
    }
}

/// One line without its end, or `None` when there is no more. No more is read than a line may have, so a child that never ends its line
/// fills no memory.
fn one_line(from: &mut impl BufRead) -> Result<Option<String>, ChildError> {
    let mut bytes = Vec::new();
    let most = MAX_LINE as u64 + 1;
    let count = from
        .take(most)
        .read_until(b'\n', &mut bytes)
        .map_err(|error| ChildError::Io(error.to_string()))?;
    if count == 0 {
        return Ok(None);
    }
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    } else if bytes.len() > MAX_LINE {
        return Err(ChildError::TooLong);
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| ChildError::Malformed)
}
