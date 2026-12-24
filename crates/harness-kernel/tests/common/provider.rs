//! A provider that is not one: a server on this computer that keeps each request and answers as the test says.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

/// One request as it came over the wire.
#[derive(Debug, Clone, Default)]
pub struct Got {
    /// `POST /v1/chat/completions HTTP/1.1`
    pub line: String,
    /// Names in small letters.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Got {
    pub fn header(&self, name: &str) -> Option<&str> {
        let mut found = self.headers.iter().filter(|(known, _)| known == name);
        let value = found.next().map(|(_, value)| value.as_str());
        assert!(found.next().is_none(), "{name} is there twice");
        value
    }
}

/// Reads one request. Nothing when the connection ends before it is whole.
pub fn read_request(stream: &mut dyn Read) -> Option<Got> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .ok()
        .filter(|count| *count > 0)?;
    let mut got = Got {
        line: line.trim_end().to_owned(),
        ..Got::default()
    };
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .ok()
            .filter(|count| *count > 0)?;
        let Some((name, value)) = line.trim_end().split_once(": ") else {
            break;
        };
        got.headers.push((name.to_lowercase(), value.to_owned()));
    }
    let length = got.header("content-length").map_or(0, |text| {
        text.parse().expect("the length of a request is a number")
    });
    got.body = vec![0; length];
    reader.read_exact(&mut got.body).ok()?;
    Some(got)
}

/// A whole answer with its length.
pub fn answer(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{headers}\r\n{body}",
        body.len()
    )
}

pub struct Provider {
    pub port: u16,
    got: Arc<Mutex<Vec<Got>>>,
}

impl Provider {
    /// Each request is answered by `play` on a thread of its own. The thread ends with the test.
    pub fn new(play: impl Fn(&Got, TcpStream) + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its number").port();
        let got: Arc<Mutex<Vec<Got>>> = Arc::default();
        let kept = Arc::clone(&got);
        let play = Arc::new(play);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (kept, play) = (Arc::clone(&kept), Arc::clone(&play));
                std::thread::spawn(move || {
                    let mut reading = stream.try_clone().expect("a second handle");
                    if let Some(request) = read_request(&mut reading) {
                        kept.lock().expect("the list").push(request.clone());
                        play(&request, stream);
                    }
                });
            }
        });
        Self { port, got }
    }

    /// Always the same answer.
    pub fn saying(text: String) -> Self {
        Self::new(move |_, mut stream| {
            stream.write_all(text.as_bytes()).expect("the answer");
        })
    }

    pub fn got(&self) -> Vec<Got> {
        self.got.lock().expect("the list").clone()
    }

    pub fn address(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}
