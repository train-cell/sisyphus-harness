//! The state of one running kernel: its home, its tokens, its instance ID and its stop flag.

use crate::home::Home;
use crate::logs;
use crate::store_ports::{LedgerBlobIndex, LedgerJournal};
use crate::tokens::{RunSecret, Tokens};
use crate::workers::Workers;
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_protocol::version::PROTOCOL_VERSION;
use harness_store::{Deps, Store};
use harness_tokenizer::count::Book;
use rand::random;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// Shared by every connection of one process.
pub struct App {
    pub home: Home,
    /// The only writer of `state/ledger.sqlite` in this process. Shared by the connections and the store.
    pub ledger: Arc<Ledger>,
    /// The store folder, with its blobs and artifacts. Its ports are the ledger's tables.
    pub store: Store,
    /// Held while a store command acts on files (`methods::act`).
    pub store_acts: Mutex<()>,
    pub instance_id: String,
    pub tokens: Tokens,
    /// Signs the run tokens of this start. Lost at exit, so a restart makes every run token useless.
    pub runs: RunSecret,
    /// The signs of life of the workers of this start.
    pub workers: Workers,
    /// The tokenizers that were found since this start. The program gives it a process of its own (`counting.rs`).
    pub tokenizers: Book,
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
        let ledger = Arc::new(
            Ledger::open(
                &home.ledger_path(),
                Arc::new(SystemClock),
                Arc::new(RandomIds),
            )
            .map_err(|error| io::Error::other(error.to_string()))?,
        );
        let store = Store::open(
            &home.store_dir(),
            Deps {
                clock: Arc::new(harness_store::SystemClock),
                ids: Arc::new(harness_store::RandomIds),
                journal: Arc::new(LedgerJournal::new(Arc::clone(&ledger))),
                blob_index: Arc::new(LedgerBlobIndex::new(Arc::clone(&ledger))),
            },
        )
        .map_err(|error| io::Error::other(error.message().to_owned()))?;
        // Crash leftovers are finished or reverted before the first request: the store's open journal rows
        // (`Store::recover`), then the command intents that a crash left open (decision 0002, "Store intents").
        let recovery = store
            .recover()
            .map_err(|error| io::Error::other(error.message().to_owned()))?;
        let intents = crate::intents::recover(&home, &ledger, &store)?;
        let app = Self {
            home,
            ledger,
            store,
            store_acts: Mutex::new(()),
            instance_id,
            tokens,
            runs: RunSecret::new(),
            workers: Workers::default(),
            tokenizers: Book::default(),
            stop: Arc::new(AtomicBool::new(false)),
            clients: AtomicUsize::new(0),
        };
        logs::line(
            &app.home,
            &format!(
                "recovered journal_rows={} swept_temp_files={} finished_intents={} reverted_intents={} reviewed_intents={}",
                recovery.entries.len(),
                recovery.swept_temp_files,
                intents.finished,
                intents.reverted,
                intents.reviewed
            ),
        );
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
