//! Command line of the kernel (decision 0002, "$APP_HOME"). Exit codes: 0 done or compatible instance
//! running, 2 usage, 3 cannot start (home refused or socket missing), 4 version conflict.

use crate::app::App;
use crate::attach::{Attached, attach_once};
use crate::counting::{self, CountProcess};
use crate::home::Home;
use crate::lock::{LockOutcome, acquire};
use crate::{secret_place, server};
use clap::Parser;
use harness_tokenizer::count::Book;
use harness_trust::sandbox::{holder, outside, relay, warden};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub const EXIT_OK: i32 = 0;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_CANNOT_START: i32 = 3;
pub const EXIT_VERSION_CONFLICT: i32 = 4;

/// The kernel process.
#[derive(Debug, Parser)]
#[command(
    name = "harness-kernel",
    version,
    about = "The trust kernel of the harness"
)]
pub struct Args {
    /// The app home: state, store, run files and logs live below it.
    #[arg(long, value_name = "DIR")]
    pub app_home: PathBuf,
    /// Exit after this many idle seconds with no client. Zero keeps the kernel running.
    #[arg(long, value_name = "SECONDS", default_value_t = 0)]
    pub idle_exit: u64,
    /// Stop when standard input reaches its end. A test program starts the kernel with a pipe as its standard input,
    /// so the kernel stops when that program dies, however it dies.
    #[arg(long)]
    pub stop_when_stdin_closes: bool,
    /// Where secrets are kept: the store of the system, or an encrypted file below the app home. A debug build keeps them in memory.
    #[arg(long, value_enum, default_value_t = secret_place::Kind::of_this_build())]
    pub secret_store: secret_place::Kind,
    /// The private file with the passphrase of the encrypted file.
    #[arg(long, value_name = "FILE")]
    pub vault_passphrase_file: Option<PathBuf>,
}

/// Parses the arguments, starts or attaches, and returns the exit code.
pub fn run() -> i32 {
    // The kernel starts itself as the warden of a sandbox. That process outlives the kernel, so it is nothing but the warden.
    let mut words = std::env::args_os().skip(1);
    let first = words.next();
    if first.as_ref().is_some_and(|word| word == warden::WORD) {
        return watch_over(words.next());
    }
    // The same for the keeper of a program that gets a key. It comes back only when it could not begin.
    if first.as_ref().is_some_and(|word| word == outside::WORD) {
        if let Err(error) = outside::keep(words) {
            eprintln!("{}", error.message());
        }
        return EXIT_CANNOT_START;
    }
    // The same for the holder of a container. Its code is the one of the command.
    if first.as_ref().is_some_and(|word| word == holder::WORD) {
        return words.next().map_or(EXIT_USAGE, |folder| {
            holder::hold(std::path::Path::new(&folder))
        });
    }
    // And for the carrier between `ssh` and the kernel, inside the sandbox.
    if first.is_some_and(|word| word == relay::WORD) {
        let port = words.next().and_then(|port| port.to_str()?.parse().ok());
        return port.map_or(EXIT_USAGE, |port| {
            relay::carry_through(port).map_or(EXIT_CANNOT_START, |()| EXIT_OK)
        });
    }
    // The method table is printed before anything else: it needs no app home, and starts nothing.
    if std::env::args().skip(1).any(|arg| arg == "--methods") {
        // A closed pipe (`| head -1`) is not an error of the listing: the write is ignored, and the exit is 0.
        let mut out = std::io::stdout().lock();
        let written = writeln!(out, "{}", crate::catalog::catalog()).and_then(|()| out.flush());
        return match written {
            Err(error) if error.kind() != std::io::ErrorKind::BrokenPipe => {
                eprintln!("harness-kernel: the method listing could not be written: {error}");
                EXIT_CANNOT_START
            }
            _ => EXIT_OK,
        };
    }
    // The kernel starts itself with this argument to count tokens (`counting.rs`). Nobody else needs it.
    if std::env::args()
        .skip(1)
        .any(|arg| arg == counting::ARGUMENT)
    {
        return counting::serve();
    }
    let args = match Args::try_parse() {
        Ok(args) => args,
        Err(error) => {
            let code = error.exit_code();
            // Help and version are printed by clap on stdout; errors go to stderr.
            if let Err(print) = error.print() {
                eprintln!("harness-kernel: the message could not be printed: {print}");
            }
            return if code == 0 { EXIT_OK } else { EXIT_USAGE };
        }
    };
    start(&args)
}

/// The warden has nobody to tell anything: the kernel that started it reads only whether it is there.
fn watch_over(folder: Option<std::ffi::OsString>) -> i32 {
    match folder.map(|folder| warden::watch(std::path::Path::new(&folder))) {
        Some(Ok(())) => EXIT_OK,
        Some(Err(_)) => EXIT_CANNOT_START,
        None => EXIT_USAGE,
    }
}

fn start(args: &Args) -> i32 {
    // Every file that this process makes is for its user only, also the ones that SQLite makes by itself. The files of an
    // artifact get their rights from its manifest.
    nix::sys::stat::umask(nix::sys::stat::Mode::from_bits_truncate(0o077));
    if let Err(error) = more_open_files() {
        crate::logs::say(&format!("it works with fewer open files: {error}"));
    }
    let home = match Home::prepare(&args.app_home) {
        Ok(home) => home,
        Err(error) => {
            eprintln!("harness-kernel: {error}");
            return EXIT_CANNOT_START;
        }
    };
    start_or_attach(home, args)
}

/// Open files for the clients, the ledger, and the wardens and pipes of the commands that run.
const OPEN_FILES: u64 = 4096;

/// macOS gives a program 256 open files until it asks for more, and that is few for one that serves everybody. It takes no more than the
/// user may have.
fn more_open_files() -> nix::Result<()> {
    use nix::sys::resource::{Resource, getrlimit, setrlimit};
    let (now, most) = getrlimit(Resource::RLIMIT_NOFILE)?;
    let wanted = most.min(OPEN_FILES);
    if now < wanted {
        setrlimit(Resource::RLIMIT_NOFILE, wanted, most)?;
    }
    Ok(())
}

/// How long a start waits, when another instance holds the lock, for the lock to be freed or for the holder to answer.
const HOLDER_WAIT: Duration = Duration::from_secs(5);
/// The pause between two rounds of trying the lock and the socket.
const ROUND: Duration = Duration::from_millis(50);

/// Takes the lock, or attaches to the instance that holds it. Each round tries both, in that order: a dying instance
/// closes its socket before it releases its lock, so a lock that is free a moment later is found by the next round.
/// Only when neither happens before the deadline does the start give up.
fn start_or_attach(home: Home, args: &Args) -> i32 {
    let deadline = Instant::now() + HOLDER_WAIT;
    loop {
        match acquire(&home.run_dir()) {
            Ok(LockOutcome::Acquired(lock)) => {
                return serve(home, lock, args);
            }
            Ok(LockOutcome::Held) => {}
            Err(error) => {
                eprintln!("harness-kernel: the instance lock failed: {error}");
                return EXIT_CANNOT_START;
            }
        }
        match attach_once(&home.socket()) {
            Ok(attached) => return report_attached(attached),
            Err(error) if Instant::now() >= deadline => {
                eprintln!(
                    "harness-kernel: another instance holds the lock but does not answer: {error}"
                );
                return EXIT_CANNOT_START;
            }
            // intentionally ignored: a refused or dropped connection means the holder has not opened its socket yet.
            Err(_) => {}
        }
        std::thread::sleep(ROUND);
    }
}

/// Reports a running instance: the same protocol major exits zero, another one is a version conflict.
fn report_attached(attached: Attached) -> i32 {
    match attached {
        Attached::Compatible { server_version } => {
            println!(
                "harness-kernel {server_version} is already running (protocol {}.{})",
                crate::PROTOCOL_VERSION.major,
                crate::PROTOCOL_VERSION.minor
            );
            EXIT_OK
        }
        Attached::Conflict { reason } => {
            eprintln!(
                "harness-kernel: {reason}; this build speaks protocol major {}: version conflict",
                crate::PROTOCOL_VERSION.major
            );
            EXIT_VERSION_CONFLICT
        }
    }
}

fn serve(home: Home, lock: crate::lock::InstanceLock, args: &Args) -> i32 {
    let passphrase_file = args.vault_passphrase_file.clone();
    let mut app = match App::open_with(home, args.secret_store, passphrase_file) {
        Ok(app) => app,
        Err(error) => {
            eprintln!("harness-kernel: {error}");
            return EXIT_CANNOT_START;
        }
    };
    match std::env::current_exe() {
        Ok(program) => app.tokenizers = Book::new(Box::new(CountProcess::new(program))),
        Err(error) => {
            eprintln!("harness-kernel: its own program cannot be found: {error}");
            return EXIT_CANNOT_START;
        }
    }
    // Commands whose kernel was killed together with their wardens. Nobody waits for this: it touches no run of this kernel, and
    // none whose warden still works.
    #[cfg(target_os = "macos")]
    std::thread::spawn(|| warden::end_left_runs(&std::env::temp_dir()));
    // Containers of a kernel that was killed. This looks at the records now and works beside: Docker may not be there.
    for name in holder::sweep(&crate::containers::records(&app.home)) {
        let text = format!(
            "the container {name} may still be there: its record cannot be read, another version of the kernel has written it, or the folder where it was written is closed; when no other kernel works with it, remove it with docker rm --force {name}, and then the folder state/containers/{name} of this home, or each start says this again"
        );
        crate::logs::line(&app.home, &text);
    }
    let idle = (args.idle_exit > 0).then(|| Duration::from_secs(args.idle_exit));
    let app = std::sync::Arc::new(app);
    if args.stop_when_stdin_closes {
        watch_stdin(std::sync::Arc::clone(&app));
    }
    let result = server::serve(&app, idle);
    drop(lock);
    match result {
        Ok(()) => EXIT_OK,
        Err(error) => {
            eprintln!("harness-kernel: the socket stopped: {error}");
            EXIT_CANNOT_START
        }
    }
}

/// Stops the kernel when its standard input reaches its end or cannot be read. The test program that started the kernel
/// holds the other end of that pipe, so the kernel ends with the program, however the program dies: a killed process
/// runs no drop code, but the system closes its pipes.
fn watch_stdin(app: std::sync::Arc<App>) {
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        let mut buffer = [0_u8; 256];
        loop {
            match input.read(&mut buffer) {
                Ok(0) => break,
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
        app.request_stop();
    });
}
