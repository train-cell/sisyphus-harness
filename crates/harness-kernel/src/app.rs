//! The state of one running kernel: its home, its tokens, its instance ID and its stop flag.

use crate::home::Home;
use crate::logs;
use crate::tokens::{RunSecret, Tokens};
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_protocol::version::PROTOCOL_VERSION;
use rand::random;
use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

/// Shared by every connection of one process.
pub struct App {
    pub home: Home,
    /// The only writer of `state/ledger.sqlite` in this process.
    pub ledger: Ledger,
    pub instance_id: String,
    pub tokens: Tokens,
    /// Signs the run tokens of this start. Lost at exit, so a restart makes every run token useless.
    pub runs: RunSecret,
    /// Set by SIGTERM, by `kernel.shutdown` or by the idle limit. Every loop stops when it is set.
    pub stop: Arc<AtomicBool>,
    /// Connections that are open now.
    pub clients: AtomicUsize,
}

impl App {
    /// Creates the tokens of this start and writes the start to the log.
    pub fn open(home: Home) -> io::Result<Self> {
        let tokens = Tokens::create(&home.run_dir())?;
        let instance_id = format!("kernel-{:016x}", random::<u64>());
        let ledger = Ledger::open(
            &home.ledger_path(),
            Arc::new(SystemClock),
            Arc::new(RandomIds),
        )
        .map_err(|error| io::Error::other(error.to_string()))?;
        let app = Self {
            home,
            ledger,
            instance_id,
            tokens,
            runs: RunSecret::new(),
            stop: Arc::new(AtomicBool::new(false)),
            clients: AtomicUsize::new(0),
        };
        logs::line(
            &app.home,
            &format!(
                "started version={} protocol={}.{} instance={}",
                env!("CARGO_PKG_VERSION"),
                PROTOCOL_VERSION.major,
                PROTOCOL_VERSION.minor,
                app.instance_id
            ),
        );
        Ok(app)
    }

    /// The stop flag as a shared handle, for signal handlers.
    pub fn stop_handle(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.stop)
    }

    pub fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    pub fn request_stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}
