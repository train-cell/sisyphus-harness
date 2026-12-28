//! The state of one running kernel: its home, its tokens, its instance ID and its stop flag.

use crate::clock::{self, InSeconds};
use crate::exam::Exams;
use crate::growth::Growth;
use crate::guards::Guards;
use crate::home::Home;
use crate::jobs::Jobs;
use crate::logs;
use crate::maintenance::Calls;
use crate::provider::Flights;
use crate::secret_place::{self, SecretPlace};
use crate::server::places_for_clients;
use crate::servers::Servers;
use crate::store_ports::{LedgerBlobIndex, LedgerJournal};
use crate::tokens::{RunSecret, Tokens};
use crate::troubles::{Trouble, Troubles};
use crate::trust::Trust;
use crate::workers::Workers;
use harness_ledger::journal::{self, OnDisk};
use harness_ledger::sealed_approvals::{self, Mark};
use harness_ledger::{Clock, Ledger, RandomIds};
use harness_protocol::version::PROTOCOL_VERSION;
use harness_store::{Deps, RecoveryAction, RecoveryReport, Store};
use harness_tokenizer::count::Book;
use nix::sys::resource::{Resource, getrlimit};
use rand::random;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

/// Shared by every connection of one process.
pub struct App {
    pub home: Home,
    /// The only writer of `state/ledger.sqlite` in this process. Shared by the connections and the store.
    pub ledger: Arc<Ledger>,
    /// The store folder, with its blobs and artifacts. Its ports are the ledger's tables.
    pub store: Store,
    /// Held while a store command acts on files (`methods::act`).
    pub store_acts: Mutex<()>,
    /// Approvals, devices and secrets.
    pub trust: Trust,
    /// Switches, locks, limits of the machine and away mode.
    pub guards: Guards,
    /// The jobs that run now (`jobs.rs`).
    pub jobs: Jobs,
    /// The programs that answer questions about the code of a run.
    pub servers: Servers,
    /// The measurements of models that go on now.
    pub exams: Exams,
    /// Held while a part is checked by the kit for plugins.
    pub checking: Mutex<()>,
    /// The same for a change of the core, which takes much longer. A person who installs a plugin does not wait for it.
    pub checking_core: Mutex<()>,
    pub flights: Flights,
    /// Messages to servers of tools at which the owner has signed in.
    pub messages: Flights,
    /// What the requests to models without a tokenizer file have in tokens.
    pub growth: Growth,
    pub instance_id: String,
    /// What this kernel could not do as it should.
    pub troubles: Arc<Troubles>,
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
    /// So many may be open at the same time.
    pub most_clients: usize,
    /// What they ask for now, and when somebody last did.
    pub calls: Calls,
}

impl App {
    /// While somebody holds this no live version moves. The lock guards no data, so a panic in an act leaves nothing half-changed behind it.
    pub fn hold_store(&self) -> MutexGuard<'_, ()> {
        self.store_acts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the app with the store of secrets that this build has by itself.
    pub fn open(home: Home) -> io::Result<Self> {
        Self::open_with(home, secret_place::Kind::of_this_build(), None)
    }

    pub fn open_with(
        home: Home,
        secrets: secret_place::Kind,
        passphrase_file: Option<PathBuf>,
    ) -> io::Result<Self> {
        Self::open_at(home, secrets, passphrase_file, clock::of_this_build())
    }

    /// Creates the tokens of this start and writes the start to the log.
    pub fn open_at(
        home: Home,
        secrets: secret_place::Kind,
        passphrase_file: Option<PathBuf>,
        clock: Arc<dyn Clock>,
    ) -> io::Result<Self> {
        let tokens = Tokens::create(&home.run_dir()).map_err(|error| in_folder("run", &error))?;
        crate::own_program::place::sweep(&home);
        let instance_id = format!("kernel-{:016x}", random::<u64>());
        let ledger = Arc::new(
            Ledger::open(&home.ledger_path(), Arc::clone(&clock), Arc::new(RandomIds))
                .map_err(|error| io::Error::other(error.to_string()))?,
        );
        // Before anything reads an approval: a ledger that came back from a backup knows a used yes as an unused one.
        let mark = sealed_approvals::check_mark(&ledger)
            .map_err(|error| io::Error::other(error.to_string()))?;
        if let Mark::WentBack { ended, unmarked } = mark {
            let text = format!(
                "the ledger went back in time; open approvals ended={ended}; devices that no longer act for the owner={unmarked}"
            );
            logs::line(&home, &text);
        }
        let troubles = Arc::new(Troubles::new(home.clone()));
        let store = Store::open(
            &home.store_dir(),
            Deps {
                clock: Arc::new(InSeconds(clock)),
                ids: Arc::new(harness_store::RandomIds),
                journal: Arc::new(LedgerJournal::new(
                    Arc::clone(&ledger),
                    Arc::clone(&troubles),
                )),
                blob_index: Arc::new(LedgerBlobIndex::new(Arc::clone(&ledger))),
            },
        )
        .map_err(|error| in_folder("store", error.message()))?;
        let mended = journal::mend_open(&ledger, || on_disk(&store))
            .map_err(|error| io::Error::other(error.to_string()))?;
        for row in mended {
            troubles.tell(Trouble {
                code: "ERR_LEDGER_CORRUPT",
                artifact_id: row.artifact_id,
                candidate_id: row.candidate_id,
                detail: if row.is_whole_again {
                    "the record of a switch did not read and was written anew from its change and from what is live"
                } else {
                    "the record of a switch does not read; what is live now stays live"
                },
            });
        }
        // Crash leftovers are finished or reverted before the first request: the store's open journal rows
        // (`Store::recover`), then the command intents that a crash left open (decision 0002, "Store intents").
        let recovery = store
            .recover()
            .map_err(|error| in_folder("store", error.message()))?;
        tell_what_is_left(&troubles, &recovery);
        let mut intents = crate::intents::recover(&home, &ledger, &store)?;
        intents.add(crate::intents::recover_at_start(&home, &ledger)?);
        // A job that was running when the kernel died ended with it: it is lost, and its session is told once.
        let lost = harness_ledger::jobs::lose_open(&ledger)
            .map_err(|error| io::Error::other(error.to_string()))?;
        let guards = Guards::open(home.root())
            .map_err(|error| io::Error::other(error.message().to_owned()))?;
        let place = SecretPlace::new(home.root().join("secrets"), secrets, passphrase_file);
        let trust = Trust::new(Arc::clone(&ledger), place);
        let app = Self {
            home,
            ledger,
            store,
            store_acts: Mutex::new(()),
            trust,
            guards,
            jobs: Jobs::default(),
            servers: Servers::default(),
            exams: Exams::default(),
            checking: Mutex::default(),
            checking_core: Mutex::default(),
            flights: Flights::default(),
            messages: Flights::default(),
            growth: Growth::default(),
            instance_id,
            troubles,
            tokens,
            runs: RunSecret::new(),
            workers: Workers::default(),
            tokenizers: Book::default(),
            stop: Arc::new(AtomicBool::new(false)),
            clients: AtomicUsize::new(0),
            most_clients: places_for_clients(getrlimit(Resource::RLIMIT_NOFILE)?.0),
            calls: Calls::new(Instant::now()),
        };
        logs::line(
            &app.home,
            &format!(
                "recovered journal_rows={} swept_temp_files={} finished_intents={} reverted_intents={} reviewed_intents={} lost_jobs={lost}",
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
        crate::left::tidy(&app);
        crate::goods::resume(&app);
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

/// Why the kernel does not start, with the part of the home where it stopped. A person reads it, so no path of the home stands in it.
fn in_folder(name: &str, why: impl std::fmt::Display) -> io::Error {
    io::Error::other(format!("the folder {name} of the app home: {why}"))
}

/// What is live now. A part that does not even say this is left where it is, and is told by the recovery.
fn on_disk(store: &Store) -> Vec<OnDisk> {
    let ids = store.artifacts.list().unwrap_or_default().into_iter();
    ids.filter_map(|artifact_id| {
        let (pointer, files) = store.artifacts.pointer_and_files(&artifact_id).ok()?;
        Some(OnDisk {
            artifact_id,
            pointer,
            files,
        })
    })
    .collect()
}

/// One artifact that cannot be put in order keeps nobody from the others, so the kernel starts and says which one it is.
fn tell_what_is_left(troubles: &Troubles, recovery: &RecoveryReport) {
    for entry in &recovery.entries {
        if let RecoveryAction::Failed(code) = entry.action {
            troubles.tell(Trouble {
                code: code.as_str(),
                artifact_id: Some(entry.artifact_id.clone()),
                candidate_id: entry.candidate_id.clone(),
                detail: "a switch that was cut off could not be ended; the next start tries again",
            });
        }
    }
    for (artifact_id, code) in &recovery.unswept {
        troubles.tell(Trouble {
            code: code.as_str(),
            artifact_id: Some(artifact_id.clone()),
            candidate_id: None,
            detail: "what a crash left in the folder of this part could not be removed",
        });
    }
}
