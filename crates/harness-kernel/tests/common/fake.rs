//! A stand-in for a running kernel of another protocol major. It holds the instance lock of the app
//! home and answers the handshake, so a real kernel started on the same home must report a conflict.

use nix::fcntl::{Flock, FlockArg};
use serde_json::{Value, json};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixListener;
use std::path::Path;

use super::Home;

/// stands in: a kernel of another protocol major, which nobody has built yet. The lock and the socket are real.
/// Dropping it releases the lock and stops answering.
pub struct FakeHolder {
    _lock: Flock<File>,
}

/// Takes the instance lock of `home` and serves the socket with a handshake reply of protocol
/// `major`. The answer carries no token and offers no capability.
pub fn hold_lock_and_answer(home: &Home, major: u32) -> FakeHolder {
    let run = home.path().join("run");
    std::fs::create_dir_all(&run).expect("the run folder");
    let lock = take_lock(home);
    let socket = home.socket();
    std::fs::remove_file(&socket).ok();
    let listener = UnixListener::bind(&socket).expect("the fake socket binds");
    std::thread::spawn(move || serve(listener, major));
    FakeHolder { _lock: lock }
}

/// Holds the instance lock of `home`, with a socket, until a client has tried that socket. Then the socket
/// closes, and the lock is released `linger` later. This is the order of a dying kernel: its sockets go before its
/// lock does. The returned thread ends when the lock is released.
pub fn hold_lock_until_a_client_tries_the_socket(
    home: &Home,
    linger: std::time::Duration,
) -> std::thread::JoinHandle<()> {
    let run = home.path().join("run");
    std::fs::create_dir_all(&run).expect("the run folder");
    let lock = take_lock(home);
    let socket = home.socket();
    std::fs::remove_file(&socket).ok();
    let listener = UnixListener::bind(&socket).expect("the holder's socket binds");
    listener
        .set_nonblocking(true)
        .expect("the holder's socket is polled");
    std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    drop(stream);
                    break;
                }
                Err(_) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
        drop(listener);
        std::fs::remove_file(&socket).ok();
        std::thread::sleep(linger);
        drop(lock);
    })
}

/// Takes the exclusive instance lock of `home`, which must be free.
fn take_lock(home: &Home) -> Flock<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(home.lock())
        .expect("the lock file");
    Flock::lock(file, FlockArg::LockExclusiveNonblock)
        .unwrap_or_else(|(_, error)| panic!("the lock is free: {error}"))
}

fn serve(listener: UnixListener, major: u32) {
    for stream in listener.incoming().flatten() {
        std::thread::spawn(move || answer(stream, major));
    }
}

fn answer(stream: std::os::unix::net::UnixStream, major: u32) {
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(clone) => clone,
        Err(_) => return,
    });
    let mut writer = stream;
    let mut line = String::new();
    if reader.read_line(&mut line).unwrap_or(0) == 0 {
        return;
    }
    let request: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
    let reply = json!({
        "jsonrpc": "2.0",
        "id": request.get("id").cloned().unwrap_or(Value::Null),
        "result": {
            "protocol": {"major": major, "minor": 0},
            "server_version": "9.0.0",
            "capabilities": [],
            "instance_id": "fake-holder-1"
        }
    });
    writer.write_all(format!("{reply}\n").as_bytes()).ok();
    writer.flush().ok();
    // Keep the connection open for a while, as a real kernel would.
    std::thread::sleep(std::time::Duration::from_millis(200));
}

/// Path of the lock file of a home, for tests that check it.
pub fn lock_path(home: &Path) -> std::path::PathBuf {
    home.join("run").join("kernel.lock")
}
