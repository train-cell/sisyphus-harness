//! The socket server: accepts clients, gives each one thread, and stops on SIGTERM, on `kernel.shutdown`, after
//! the idle limit, or when its socket file is gone (decision 0002, "Socket protocol").
//!
//! Each connection has its own thread, so a slow or half-open client blocks only itself. The number of clients
//! is capped, a line is read with a size limit, the handshake has a deadline, and a write that cannot finish is
//! a dead client.

use crate::app::App;
use crate::envelope::{failure, notification};
use crate::errors::KernelError;
use crate::line::{LineReader, Next};
use crate::logs;
use crate::maintenance::{Rhythm, Schedule, reclaim};
use crate::peer::{has_left, peer_uid};
use crate::session::{MAX_LINE, Session};
use harness_protocol::canonical_json;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Clients that may be connected at the same time. One that is still costs a thread, 70 KiB and less than a hundredth of one percent of a
/// processor (measured with 512 of them, decision D78).
const MOST_CLIENTS: usize = 256;
/// Where the user may have few open files there are fewer places, and never fewer than these.
const FEWEST_CLIENTS: usize = 64;

/// How many clients a kernel with so many open files takes. Each needs two, and at least half of all files stay for the ledger and for the
/// commands in the sandbox, unless there are very few.
pub fn places_for_clients(open_files: u64) -> usize {
    usize::try_from(open_files / 4).map_or(MOST_CLIENTS, |places| {
        places.clamp(FEWEST_CLIENTS, MOST_CLIENTS)
    })
}
/// The bytes of `sun_path`, the terminating zero included.
const MAX_SOCKET_PATH: usize = 104;
/// A new connection has this long to send its handshake.
pub const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);
/// A connection that asks for nothing for this long is closed. A subscriber is exempt: it is sent keep-alives.
pub const IDLE_DEADLINE: Duration = Duration::from_secs(300);

/// A subscribed connection that has sent nothing for this long gets an empty `kernel.keepalive` notification.
pub const KEEPALIVE_EVERY: Duration = Duration::from_secs(30);
/// A reply that cannot be written in this time means a client that does not read: it is closed.
pub const WRITE_DEADLINE: Duration = Duration::from_secs(10);
/// How often loops look at the stop flag.
const TICK: Duration = Duration::from_millis(100);
/// How often the kernel looks for approvals whose time is over.
const EXPIRE_EVERY: Duration = Duration::from_secs(5);

/// So many clients come in during one turn of the loop at most. Then the kernel looks after the commands in the sandbox, its socket and its end,
/// also while more and more clients come.
const MOST_IN_A_TURN: usize = 64;

/// How often the kernel looks whether the socket file is still its own.
const SOCKET_CHECK: Duration = Duration::from_secs(1);

/// The file behind a path: its device and its number there. `None` when nothing is at the path or it cannot be read.
fn file_at(path: &Path) -> Option<(u64, u64)> {
    let found = path.symlink_metadata().ok()?;
    Some((found.dev(), found.ino()))
}

/// Runs the kernel until it is stopped. The instance lock must be held by the caller.
pub fn serve(app: &Arc<App>, idle: Option<Duration>) -> io::Result<()> {
    serve_with(app, idle, Rhythm::DAILY)
}

/// The same with another rhythm of the cleanup, for a test that cannot wait for a day.
pub fn serve_with(app: &Arc<App>, idle: Option<Duration>, rhythm: Rhythm) -> io::Result<()> {
    signal_hook::flag::register(signal_hook::consts::SIGTERM, Arc::clone(&stop_flag(app)))?;
    signal_hook::flag::register(signal_hook::consts::SIGINT, Arc::clone(&stop_flag(app)))?;
    let socket = app.home.socket();
    // A Unix socket path holds at most 103 bytes and a terminating zero (the `sun_path` of macOS and Linux).
    let length = socket.as_os_str().len();
    if length >= MAX_SOCKET_PATH {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "the socket path is {length} bytes, the limit is {}; use a shorter app home",
                MAX_SOCKET_PATH - 1
            ),
        ));
    }
    // The instance lock is ours, so a socket file left by a crash is stale and can go.
    if socket.symlink_metadata().is_ok() {
        std::fs::remove_file(&socket)?;
    }
    // The cleanup of unreferenced content runs before the socket exists, so a start that dies in it serves nothing.
    reclaim(app);
    expire_approvals(app);
    let listener = UnixListener::bind(&socket)?;
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    listener.set_nonblocking(true)?;
    let me = nix::unistd::geteuid().as_raw();
    let own_socket = file_at(&socket);
    let is_ours = |socket: &Path| own_socket.is_some() && file_at(socket) == own_socket;
    let mut socket_checked = Instant::now();
    let own_app = Arc::clone(app);
    let writer = std::thread::Builder::new().spawn(move || write_beside(&own_app, rhythm))?;
    logs::line(&app.home, "listening");
    let mut last_activity = Instant::now();
    while !app.stopping() {
        if take_in(app, &listener, me) > 0 {
            last_activity = Instant::now();
        }
        let now = Instant::now();
        // A job works although nobody is connected, so the kernel stays up while one runs.
        if app.clients.load(Ordering::SeqCst) > 0 || !app.jobs.is_empty() {
            last_activity = now;
        }
        if app.guards.look(&app.ledger) {
            app.servers.look();
            app.flights.look(&app.ledger, &app.workers);
            app.messages.look(&app.ledger, &app.workers);
            crate::jobs::Jobs::look(app);
        }
        // Only a mistake of ours ends it before the kernel stops. The next kernel writes down what this one can no longer.
        if writer.is_finished() && !app.stopping() {
            logs::line(
                &app.home,
                "nothing is written beside the callers any more; stopping",
            );
            app.request_stop();
        }
        // A kernel whose socket file is gone or replaced cannot be reached, and it would keep the lock from the next one.
        if socket_checked.elapsed() >= SOCKET_CHECK {
            socket_checked = now;
            if !is_ours(&socket) {
                logs::line(&app.home, "the socket file is gone or not ours; stopping");
                app.request_stop();
            }
        }
        if let Some(limit) = idle
            && last_activity.elapsed() >= limit
        {
            logs::line(&app.home, "idle limit reached");
            app.request_stop();
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    if !app.guards.close(&app.ledger) {
        logs::line(&app.home, "a command in the sandbox did not end in time");
    }
    drain(app);
    if writer.join().is_err() {
        logs::line(&app.home, "the writing beside the callers has failed");
    }
    if is_ours(&socket) {
        std::fs::remove_file(&socket)?;
    }
    logs::line(&app.home, "stopped");
    Ok(())
}

/// What has to be written down again and again although nobody asks for it. Each of these waits up to five seconds for a busy ledger, and in
/// that time a new caller has to get in. So they have a thread of their own, one after the other, and it ends with the kernel. The cleanup is
/// one of them: while it works, the kernel goes on to look after the commands in the sandbox.
fn write_beside(app: &App, rhythm: Rhythm) {
    let mut expired = Instant::now();
    let mut kept = Instant::now();
    let mut cleanup = Schedule::new(rhythm, Instant::now());
    while !app.stopping() {
        if expired.elapsed() >= EXPIRE_EVERY {
            expire_approvals(app);
            expired = Instant::now();
        }
        // A kernel that was asked to stop waits for one of them at most.
        if !app.stopping() {
            crate::workers::abandon_ended(app);
        }
        if !app.stopping() {
            app.guards.write_ends(&app.ledger);
        }
        if !app.stopping() {
            crate::jobs::Jobs::keep(app, &mut kept);
        }
        let now = Instant::now();
        let has_run = || !app.workers.live(now).is_empty();
        if !app.stopping() && cleanup.due(&app.calls, has_run, now) {
            reclaim(app);
            cleanup.ran(now);
        }
        std::thread::sleep(TICK);
    }
}

/// Ends the approvals whose time is over, so that the lists of what is open tell the truth also when nobody asks for one.
fn expire_approvals(app: &App) {
    if let Err(error) = harness_ledger::approvals::expire_due(&app.ledger) {
        let text = format!("old approvals could not be ended: {}", error.code());
        logs::line(&app.home, &text);
    }
}

fn stop_flag(app: &Arc<App>) -> Arc<std::sync::atomic::AtomicBool> {
    app.stop_handle()
}

/// Waits up to two seconds for the open connections to notice the stop.
fn drain(app: &App) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while app.clients.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
        std::thread::sleep(TICK);
    }
}

/// Takes in everybody who waits, and never more than [`MOST_IN_A_TURN`]. With one in each turn at most two hundred came in during a second, the
/// queue of the system was full (128 on a Mac), and it refused the rest as if no kernel ran. Nothing is read from a client here, and the one line
/// for a client without a place goes into an empty buffer, so none of them can hold up the turn. A kernel that is told to stop takes in no more.
fn take_in(app: &Arc<App>, listener: &UnixListener, me: u32) -> usize {
    let mut come = 0;
    while come < MOST_IN_A_TURN && !app.stopping() {
        match listener.accept() {
            Ok((stream, _)) => {
                come += 1;
                accept(app, stream, me);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
            Err(error) => {
                logs::line(&app.home, &format!("accept failed: {}", error.kind()));
                std::thread::sleep(TICK);
                break;
            }
        }
    }
    come
}

/// Gives a new connection its thread. Only the user `me`, whose process this is, may talk to the kernel.
fn accept(app: &Arc<App>, stream: UnixStream, me: u32) {
    match peer_uid(&stream) {
        Ok(uid) if uid == me => {}
        _ => {
            logs::line(&app.home, "a connection from another user was closed");
            return;
        }
    }
    if app.clients.load(Ordering::SeqCst) >= app.most_clients {
        if write_line(&stream, &failure(None, &KernelError::too_many_clients())).is_err() {
            logs::line(&app.home, "a refused client could not be told why");
        }
        return;
    }
    app.clients.fetch_add(1, Ordering::SeqCst);
    let guard = ClientGuard(Arc::clone(app));
    // A system without a free thread refuses this one client: the guard goes with the closure, and the socket closes.
    let started = std::thread::Builder::new().spawn(move || {
        run_connection(&guard.0, stream);
    });
    if let Err(error) = started {
        logs::line(
            &app.home,
            &format!("no thread for a client: {}", error.kind()),
        );
    }
}

/// Decrements the client count when the connection ends, however it ends.
struct ClientGuard(Arc<App>);

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.0.clients.fetch_sub(1, Ordering::SeqCst);
    }
}

fn run_connection(app: &Arc<App>, stream: UnixStream) {
    // An accepted socket can inherit the non-blocking mode of the listener (macOS does). A write to a
    // non-blocking socket fails once the system buffer is full, so a large answer would cut the connection.
    if stream.set_nonblocking(false).is_err()
        || stream.set_read_timeout(Some(TICK)).is_err()
        || stream.set_write_timeout(Some(WRITE_DEADLINE)).is_err()
    {
        return;
    }
    let Ok(writer) = stream.try_clone().map(Arc::new) else {
        return;
    };
    // The same handle again: a third one for each client leaves too few open files for the commands in the sandbox.
    let other_end = Arc::clone(&writer);
    let mut reader = LineReader::new(stream);
    let mut session = Session::new(Arc::clone(app));
    session.ask_whether_gone(Box::new(move || has_left(&other_end)));
    let opened = Instant::now();
    let mut last_line = Instant::now();
    let mut last_sent = Instant::now();
    loop {
        if app.stopping() {
            break;
        }
        let notes = match session.pump() {
            Ok(notes) => notes,
            Err(error) => {
                // A subscriber whose lease has moved on is told why, and the connection closes.
                if write_line(&writer, &failure(None, &error)).is_err() {
                    logs::line(
                        &app.home,
                        "a client refused by its lease could not be told why",
                    );
                }
                break;
            }
        };
        for note in notes {
            if write_line(&writer, &note).is_err() {
                return;
            }
            last_sent = Instant::now();
        }
        if session.is_subscribed() && last_sent.elapsed() >= KEEPALIVE_EVERY {
            if write_line(&writer, &notification("kernel.keepalive", json!({}))).is_err() {
                return;
            }
            last_sent = Instant::now();
        }
        match reader.next_line(MAX_LINE) {
            Ok(Next::Line(bytes)) => {
                last_line = Instant::now();
                let reply = {
                    let _at_work = app.calls.begin();
                    session.handle(&bytes)
                };
                crate::fault::point("kernel.reply.before_send");
                if write_line(&writer, &reply.message).is_err() || reply.close {
                    break;
                }
                last_sent = Instant::now();
            }
            Ok(Next::TooLong) => {
                if write_line(&writer, &failure(None, &KernelError::too_long())).is_err() {
                    logs::line(
                        &app.home,
                        "a client with a line too long could not be told why",
                    );
                }
                break;
            }
            Ok(Next::Idle) => {
                if !session.is_ready() && opened.elapsed() >= HANDSHAKE_DEADLINE {
                    let error = KernelError::unauthenticated("no handshake in time");
                    if write_line(&writer, &failure(None, &error)).is_err() {
                        logs::line(
                            &app.home,
                            "a client without a handshake could not be told why",
                        );
                    }
                    break;
                }
                if idle_closes(
                    session.is_ready(),
                    session.is_subscribed() || session.holds_an_exam(),
                    last_line.elapsed(),
                ) {
                    break;
                }
            }
            Ok(Next::Closed) | Err(_) => break,
        }
    }
}

/// Whether a connection is closed for idleness: a ready connection that has asked for nothing for `IDLE_DEADLINE`. A subscriber is
/// kept, and so is one that holds the measurement of a model.
pub fn idle_closes(ready: bool, is_kept: bool, idle_for: Duration) -> bool {
    ready && !is_kept && idle_for >= IDLE_DEADLINE
}

/// Writes one message and its newline, then flushes. The text is canonical JSON, the form in which the ledger stores the
/// answer of a command, so the answer to a repeat is the same line, byte for byte.
pub fn write_line(mut stream: &UnixStream, message: &Value) -> io::Result<()> {
    let mut text = canonical_json(message);
    text.push('\n');
    stream.write_all(text.as_bytes())?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// The user of the other end is read from the socket itself. A connection of another user gets no answer at all and
    /// takes no place among the clients.
    #[test]
    fn a_connection_of_another_user_is_closed_without_an_answer() {
        let folder = tempfile::tempdir().unwrap();
        let home = crate::home::Home::prepare(folder.path()).unwrap();
        let app = Arc::new(App::open(home).unwrap());
        let me = nix::unistd::geteuid().as_raw();
        let (mut client, kernel) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        accept(&app, kernel, me + 1);
        assert_eq!(client.read(&mut [0; 16]).unwrap(), 0, "closed at once");
        assert_eq!(app.clients.load(Ordering::SeqCst), 0);
        let (_client, kernel) = UnixStream::pair().unwrap();
        accept(&app, kernel, me);
        assert_eq!(app.clients.load(Ordering::SeqCst), 1);
        app.request_stop();
    }

    /// A hundred wait in the queue of the system. One turn takes in 64 of them, the next one the rest, and then nobody waits. After the word to stop
    /// nobody comes in.
    #[test]
    fn one_turn_takes_in_everybody_who_waits_and_never_more_than_64() {
        use nix::sys::resource::{Resource, getrlimit, setrlimit};
        let (_, most) = getrlimit(Resource::RLIMIT_NOFILE).unwrap();
        setrlimit(Resource::RLIMIT_NOFILE, most.min(4096), most).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let home = crate::home::Home::prepare(folder.path()).unwrap();
        let app = Arc::new(App::open(home).unwrap());
        let me = nix::unistd::geteuid().as_raw();
        let place = folder.path().join("s");
        let listener = UnixListener::bind(&place).unwrap();
        listener.set_nonblocking(true).unwrap();
        let come = |many: usize| -> Vec<UnixStream> {
            let connects = |_| UnixStream::connect(&place).unwrap();
            (0..many).map(connects).collect()
        };
        let _waiting = come(100);
        assert_eq!([0; 3].map(|_| take_in(&app, &listener, me)), [64, 36, 0]);
        app.request_stop();
        let _late = come(1);
        assert_eq!(take_in(&app, &listener, me), 0);
    }

    /// A user with few open files keeps the 64 places that were always there, and nobody gets more than 256.
    #[test]
    fn there_are_as_many_places_for_clients_as_the_open_files_allow() {
        let places = [0, 176, 256, 400, 1024, 4096, u64::MAX].map(places_for_clients);
        assert_eq!(places, [64, 64, 64, 100, 256, 256, 256]);
    }

    #[test]
    fn a_subscriber_is_never_closed_for_idleness() {
        assert!(!idle_closes(true, true, IDLE_DEADLINE * 10));
    }

    #[test]
    fn another_ready_connection_closes_after_five_minutes_without_a_request() {
        assert!(!idle_closes(
            true,
            false,
            IDLE_DEADLINE - Duration::from_secs(1)
        ));
        assert!(idle_closes(true, false, IDLE_DEADLINE));
    }

    #[test]
    fn a_connection_without_a_handshake_is_not_closed_by_the_idle_rule() {
        assert!(!idle_closes(false, false, IDLE_DEADLINE * 10));
    }
}
