//! Command line of the kernel (decision 0002, "$APP_HOME"). Exit codes: 0 done or compatible instance
//! running, 2 usage, 3 cannot start (home refused or socket missing), 4 version conflict.

use crate::app::App;
use crate::attach::{Attached, attach};
use crate::home::Home;
use crate::lock::{LockOutcome, acquire};
use crate::server;
use clap::Parser;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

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
}

/// Parses the arguments, starts or attaches, and returns the exit code.
pub fn run() -> i32 {
    // The method table is printed before anything else: it needs no app home, and starts nothing.
    if std::env::args().skip(1).any(|arg| arg == "--methods") {
        // A closed pipe (`| head -1`) is not an error of the listing: the write is ignored, and the exit is 0.
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{}", crate::catalog::catalog());
        let _ = out.flush();
        return EXIT_OK;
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

fn start(args: &Args) -> i32 {
    let home = match Home::prepare(&args.app_home) {
        Ok(home) => home,
        Err(error) => {
            eprintln!("harness-kernel: {error}");
            return EXIT_CANNOT_START;
        }
    };
    match acquire(&home.run_dir()) {
        Ok(LockOutcome::Acquired(lock)) => serve(home, lock, args.idle_exit),
        Ok(LockOutcome::Held) => match attach(&home.socket()) {
            Ok(Attached::Compatible { server_version }) => {
                println!(
                    "harness-kernel {server_version} is already running (protocol {}.{})",
                    crate::PROTOCOL_VERSION.major,
                    crate::PROTOCOL_VERSION.minor
                );
                EXIT_OK
            }
            Ok(Attached::Conflict { reason }) => {
                eprintln!(
                    "harness-kernel: {reason}; this build speaks protocol major {}: version conflict",
                    crate::PROTOCOL_VERSION.major
                );
                EXIT_VERSION_CONFLICT
            }
            Err(error) => {
                eprintln!(
                    "harness-kernel: another instance holds the lock but does not answer: {error}"
                );
                EXIT_CANNOT_START
            }
        },
        Err(error) => {
            eprintln!("harness-kernel: the instance lock failed: {error}");
            EXIT_CANNOT_START
        }
    }
}

fn serve(home: Home, lock: crate::lock::InstanceLock, idle_exit: u64) -> i32 {
    let app = match App::open(home) {
        Ok(app) => app,
        Err(error) => {
            eprintln!("harness-kernel: {error}");
            return EXIT_CANNOT_START;
        }
    };
    let idle = (idle_exit > 0).then(|| Duration::from_secs(idle_exit));
    let app = std::sync::Arc::new(app);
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
