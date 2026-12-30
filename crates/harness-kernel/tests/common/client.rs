//! A line client for the kernel socket: one JSON text per line, read with the same limits as the kernel.
//! It sends the envelope as given and returns what the kernel answered, so tests can check the exact
//! wire form.

use serde_json::{Value, json};
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

pub struct Client {
    reader: BufReader<UnixStream>,
    writer: UnixStream,
    next_id: u64,
}

/// A line comes within this time, also on a busy computer, and so does the answer to a call that waits for nobody. Many tests see by it that a
/// kernel waits which should not. So whatever goes on beside such a call has to last longer: a command or a job of a test, or a hold.
const LIMIT: Duration = Duration::from_secs(20);
/// Among other lines the one that is wanted comes within this time. The kernel says every 30 seconds that it is still there.
const AMONG_OTHERS: Duration = Duration::from_secs(120);

impl Client {
    /// Connects to the socket. Reads and writes give up after 20 seconds, so a test never hangs. When nobody takes the connection, the error
    /// names the line of the test and what the system said.
    #[track_caller]
    pub fn connect(path: &Path) -> Self {
        match Self::open(path) {
            Ok(client) => client,
            Err(error) => panic!("the socket accepts a connection: {error}"),
        }
    }

    /// Nothing when nobody takes the connection, because the kernel is not there any more.
    pub fn try_connect(path: &Path) -> Option<Self> {
        Self::open(path).ok()
    }

    fn open(path: &Path) -> io::Result<Self> {
        let stream = UnixStream::connect(path)?;
        stream
            .set_read_timeout(Some(LIMIT))
            .expect("a read timeout");
        stream
            .set_write_timeout(Some(LIMIT))
            .expect("a write timeout");
        let writer = stream.try_clone().expect("a second handle of the socket");
        Ok(Self {
            reader: BufReader::new(stream),
            writer,
            next_id: 0,
        })
    }

    /// Waits up to `limit` for each line. A test that waits for a timer of the kernel raises the default of 20
    /// seconds with this.
    pub fn wait_up_to(&mut self, limit: Duration) {
        self.reader
            .get_ref()
            .set_read_timeout(Some(limit))
            .expect("a read timeout");
    }

    /// The same client, whose answers may wait for nothing that goes on beside them, whatever limit it had.
    #[must_use]
    pub fn at_once(mut self) -> Self {
        self.wait_up_to(LIMIT);
        self
    }

    /// Sends one line as it is. The newline is added here.
    pub fn send_raw(&mut self, text: &str) {
        assert!(self.try_send_raw(text), "the line is written");
    }

    /// The same. False when nobody reads any more, because the kernel is not there.
    pub fn try_send_raw(&mut self, text: &str) -> bool {
        let line = format!("{text}\n");
        self.writer.write_all(line.as_bytes()).is_ok() && self.writer.flush().is_ok()
    }

    /// Whether something has come that nobody has read yet.
    pub fn has_message(&mut self) -> bool {
        let limit = self.reader.get_ref().read_timeout().expect("the limit");
        self.wait_up_to(Duration::from_millis(1));
        let is_there = self.reader.fill_buf().is_ok();
        self.reader
            .get_ref()
            .set_read_timeout(limit)
            .expect("a read timeout");
        is_there
    }

    /// Reads one line as text, without its newline. `None` when the kernel closed the connection.
    pub fn read_raw(&mut self) -> Option<String> {
        let mut line = String::new();
        match self.reader.read_line(&mut line) {
            Ok(0) | Err(_) => None,
            Ok(_) => Some(line.trim_end_matches('\n').to_owned()),
        }
    }

    /// Reads the next message as JSON. Panics when the connection is closed.
    pub fn read_message(&mut self) -> Value {
        let line = self.read_raw().expect("the kernel sent a line");
        serde_json::from_str(&line).expect("the kernel sent JSON")
    }

    /// Sends a request for `method` with `params` and returns the answer to it. Notifications that
    /// arrive first are skipped; use [`read_message`](Self::read_message) to read them instead.
    pub fn call(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = format!("req-{:06}", self.next_id);
        let envelope = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.send_raw(&envelope.to_string());
        self.answer_to(&id)
    }

    /// Sends an envelope exactly as given, for tests of malformed or unusual requests.
    pub fn call_with(&mut self, envelope: Value) -> Value {
        self.send_raw(&envelope.to_string());
        self.next_answer()
    }

    /// The next answer, that is the next message without a method. Notifications have a method.
    pub fn next_answer(&mut self) -> Value {
        self.next_that(|message| message.get("method").is_none())
    }

    /// The next message that fits; the ones before it are skipped. Each of them has the limit of a line, and all together have
    /// two minutes: the kernel says to a subscriber every 30 seconds that it is still there, so with a longer limit this would never end.
    pub fn next_that(&mut self, fits: impl Fn(&Value) -> bool) -> Value {
        let limit = self.reader.get_ref().read_timeout().expect("the limit");
        let until = Instant::now() + limit.expect("a client has a limit").max(AMONG_OTHERS);
        loop {
            let message = self.read_message();
            if fits(&message) {
                return message;
            }
            assert!(Instant::now() < until, "it never came: {message}");
        }
    }

    /// A second handle of the socket, for a test that writes while this client reads.
    pub fn writer(&self) -> UnixStream {
        self.writer
            .try_clone()
            .expect("a second handle of the socket")
    }

    /// The first answer whose `id` equals `id`. Messages with a method are notifications.
    fn answer_to(&mut self, id: &str) -> Value {
        self.next_that(|message| {
            message.get("method").is_none() && message.get("id").and_then(Value::as_str) == Some(id)
        })
    }

    /// The first message of a connection: `kernel.handshake` with the given protocol major and token.
    pub fn handshake(&mut self, token: Option<&str>) -> Value {
        self.handshake_as(1, token)
    }

    /// A handshake that claims protocol major `major`.
    pub fn handshake_as(&mut self, major: u32, token: Option<&str>) -> Value {
        let mut params = json!({
            "protocol": {"major": major, "minor": 0},
            "client_name": "test-client",
            "client_version": "0.1.0",
            "capabilities": ["kernel"],
        });
        if let Some(token) = token {
            params["session_token"] = json!(token);
        }
        self.call("kernel.handshake", params)
    }
}
