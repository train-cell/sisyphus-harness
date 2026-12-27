//! Two small relays that join the port of the recording proxy inside a Linux sandbox to the proxy outside. The network of the
//! sandbox has only its own loopback address, so the way between the two is a socket file in the private folder of the run.
//!
//! The relay outside knows one address, and the relay inside knows one file. Neither takes a target from the program.

use crate::error::{Code, Result, TrustError, io_error};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

/// More connections than this wait for one to end.
const MAX_CONNECTIONS: usize = 128;
pub(super) const PAUSE: Duration = Duration::from_millis(5);
/// Who waits for bytes asks again after this time. macOS now and then does not wake the reader of a socket file when the other
/// side ends its writing (about once in 2,000 connections on a busy computer), and a new question hears of the end at once.
const ASK_AGAIN: Duration = Duration::from_millis(500);
const READY: &str = "proxy-ready";

/// Starts the relay in the background, waits until it listens, then becomes the command.
const START: &str = r#""$1" "$2" "$3" "$4" &
relay=$!
while [ ! -e "$4" ]; do
  kill -0 "$relay" 2>/dev/null || exit 126
  sleep 0.01
done
shift 4
exec "$@""#;

fn failed(error: &std::io::Error) -> TrustError {
    io_error(
        Code::SandboxUnavailable,
        "the way to the proxy cannot be opened",
        error,
    )
}

/// The command that runs inside the sandbox instead of `argv`, with the relay beside it.
pub(super) fn inside_command(folder: &Path, port: u16, argv: &[String]) -> Result<Vec<String>> {
    let program = std::env::current_exe()
        .ok()
        .map(|own| own.with_file_name("harness-sandbox-bridge"))
        .filter(|path| path.is_file())
        .ok_or_else(|| {
            TrustError::new(
                Code::SandboxUnavailable,
                "the relay of the sandbox is not installed",
            )
        })?;
    Ok(command(&program, folder, port, argv))
}

/// The same with a named program for the relay.
#[must_use]
pub fn command(program: &Path, folder: &Path, port: u16, argv: &[String]) -> Vec<String> {
    let name = |path: PathBuf| path.to_string_lossy().into_owned();
    let start = ["/bin/sh", "-c", START, "sh"].map(str::to_owned);
    let own = [
        name(program.to_path_buf()),
        port.to_string(),
        name(folder.join("proxy")),
        name(folder.join(READY)),
    ];
    start
        .into_iter()
        .chain(own)
        .chain(argv.iter().cloned())
        .collect()
}

/// The relay outside: from the socket file to the port of the proxy. It ends when it is dropped.
#[derive(Debug)]
pub struct Outside {
    stop: Arc<AtomicBool>,
}

impl Outside {
    /// Listens on a new socket file.
    pub fn start(socket: &Path, port: u16) -> Result<Self> {
        let listener = UnixListener::bind(socket).map_err(|error| failed(&error))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| failed(&error))?;
        let stop = Arc::new(AtomicBool::new(false));
        let is_stopped = Arc::clone(&stop);
        let proxy = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
        thread::spawn(move || {
            serve(
                &is_stopped,
                || listener.accept().map(|(stream, _)| stream),
                move || TcpStream::connect_timeout(&proxy, Duration::from_secs(10)),
            );
        });
        Ok(Self { stop })
    }
}

impl Drop for Outside {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// The relay inside: from the port on the loopback address of the sandbox to the socket file. `ready` is made when it
/// listens. It returns only when it cannot listen.
pub fn inside(port: u16, socket: &Path, ready: &Path) -> Result<()> {
    let listener =
        TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|error| failed(&error))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| failed(&error))?;
    std::fs::write(ready, "").map_err(|error| failed(&error))?;
    let socket = socket.to_path_buf();
    serve(
        &AtomicBool::new(false),
        || listener.accept().map(|(stream, _)| stream),
        move || UnixStream::connect(&socket),
    );
    Ok(())
}

/// Both kinds of streams, as far as a relay needs them.
pub(super) trait Stream: Read + Write + Send + Sized + 'static {
    fn copy(&self) -> std::io::Result<Self>;
    fn end(&self, how: Shutdown);
    /// A read waits for bytes, and comes back without any after `ASK_AGAIN`.
    fn wait_for_data(&self) -> std::io::Result<()>;
}

macro_rules! stream {
    ($kind:ty) => {
        impl Stream for $kind {
            fn copy(&self) -> std::io::Result<Self> {
                self.try_clone()
            }
            fn end(&self, how: Shutdown) {
                // intentionally ignored: the other side may have closed it already.
                let _ = self.shutdown(how);
            }
            fn wait_for_data(&self) -> std::io::Result<()> {
                self.set_nonblocking(false)?;
                // intentionally ignored: macOS refuses it only when both sides have ended the connection, and then no read waits.
                let _ = self.set_read_timeout(Some(ASK_AGAIN));
                Ok(())
            }
        }
    };
}
stream!(TcpStream);
stream!(UnixStream);

fn serve<A: Stream, B: Stream>(
    stop: &AtomicBool,
    accept: impl Fn() -> std::io::Result<A>,
    connect: impl Fn() -> std::io::Result<B> + Send + Sync + 'static,
) {
    let connect = Arc::new(connect);
    let open = Arc::new(AtomicUsize::new(0));
    while !stop.load(Ordering::SeqCst) {
        if open.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
            thread::sleep(PAUSE);
            continue;
        }
        let Ok(from) = accept() else {
            thread::sleep(PAUSE);
            continue;
        };
        let (connect, open) = (Arc::clone(&connect), Arc::clone(&open));
        open.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            // Without a proxy the program sees a closed connection.
            if let Ok(to) = connect()
                && from.wait_for_data().is_ok()
                && to.wait_for_data().is_ok()
            {
                join(from, to);
            }
            open.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

/// Carries bytes both ways until both sides have ended.
pub(super) fn join<A: Stream, B: Stream>(one: A, other: B) {
    let (Ok(one_copy), Ok(other_copy)) = (one.copy(), other.copy()) else {
        return;
    };
    let back = thread::spawn(move || carry(other_copy, one_copy));
    carry(one, other);
    // intentionally ignored: the thread only copies, and its end is all that matters.
    let _ = back.join();
}

fn carry<A: Stream, B: Stream>(mut from: A, mut to: B) {
    let mut room = [0; 8 * 1024];
    // A broken connection ends both ways, and the program sees that itself.
    loop {
        match from.read(&mut room) {
            Ok(0) => break,
            Ok(count) if to.write_all(&room[..count]).is_err() => break,
            Ok(_) => {}
            Err(error) => match error.kind() {
                ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted => {}
                _ => break,
            },
        }
    }
    to.end(Shutdown::Write);
    from.end(Shutdown::Read);
}
