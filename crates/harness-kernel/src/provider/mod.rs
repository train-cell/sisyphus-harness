//! Requests to a provider that need a key, or that somebody has to watch (plan §5.4 "Provider broker"). The worker of a run names a
//! provider and gives a body. The broker checks it and adds the key, and the answer waits here, piece by piece and without a secret,
//! until the worker takes it. A request ends with its run, with its lease, when nobody asks for it, or with the kernel.

pub mod company;
pub mod grants;
pub mod transport;

use crate::app::App;
use crate::errors::{KernelError, Retry, short};
use crate::workers::Workers;
use harness_ledger::{Ledger, LedgerError, runs};
use harness_trust::secrets::broker::{Broker, ProviderRequest, Receipt, ServerReceipt, Shown};
use harness_trust::{Code, TrustError};
use rand::random;
use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use transport::{Cord, Http};

/// Requests of one run at once, and of all runs together.
const MOST_OF_RUN: usize = 8;
const MOST: usize = 64;
/// Requests of one run that have ended and can still be asked about. Each of them can hold an answer that nobody has taken.
const MOST_ENDED: usize = 16;
/// So much of an answer waits for its worker. Then the provider waits too.
const MOST_WAITING: usize = 4 << 20;
/// A worker that is there asks again long before this.
const FORGOTTEN: Duration = Duration::from_secs(60);
/// How often a call that waits for an answer looks whether its worker is still there.
const LOOK: Duration = Duration::from_millis(250);
/// How long the end of a request can still be asked about.
const REMEMBERED: Duration = Duration::from_secs(120);
/// So much of a refusal is read for its reason.
const MOST_OF_REFUSAL: usize = 4 << 10;
/// How providers and local servers say that a request is longer than the window. In small letters.
const TOO_LONG: [&str; 8] = [
    "context_length_exceeded",
    "context length",
    "context window",
    "context size",
    "context limit",
    "prompt is too long",
    "input is too long",
    "input token count",
];

/// Whether these words of a provider say that a request was longer than the window of the model.
#[must_use]
pub fn says_too_long(words: &str) -> bool {
    let said = words.to_lowercase();
    TOO_LONG.iter().any(|words| said.contains(words))
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What is known of a request that has ended: numbers, and no content.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ended {
    pub status: u16,
    pub request_bytes: u64,
    pub answer_bytes: u64,
    /// The request cannot have cost more than this. Zero for a message to a server of tools, which has no price.
    pub most_micro_usd: u64,
}

impl From<Receipt> for Ended {
    fn from(receipt: Receipt) -> Self {
        Self {
            status: receipt.status,
            request_bytes: receipt.request_bytes,
            answer_bytes: receipt.answer_bytes,
            most_micro_usd: receipt.most_micro_usd,
        }
    }
}

impl From<ServerReceipt> for Ended {
    fn from(receipt: ServerReceipt) -> Self {
        Self {
            status: receipt.status,
            request_bytes: receipt.request_bytes,
            answer_bytes: receipt.answer_bytes,
            most_micro_usd: 0,
        }
    }
}

/// The head of an answer: its status and the headers that a caller needs.
pub type Head = (u16, Vec<(String, String)>);

#[derive(Debug)]
struct State {
    head: Option<Head>,
    is_head_told: bool,
    /// Whether anything of the answer has come. The worker takes `data`, and this stays.
    has_begun: bool,
    data: VecDeque<u8>,
    /// The beginning of an answer that refuses the request. The worker takes `data`, and this stays.
    refusal: Vec<u8>,
    end: Option<(Instant, Result<Ended, KernelError>)>,
    asked: Instant,
}

/// One request on its way.
#[derive(Debug)]
pub struct Flight {
    /// Its name in the settings of the owner.
    provider: String,
    run_id: String,
    lease_epoch: i64,
    cord: Cord,
    state: Mutex<State>,
    changed: Condvar,
}

/// What a worker gets when it asks.
#[derive(Debug)]
pub struct Piece {
    pub head: Option<Head>,
    pub data: Vec<u8>,
    /// The end, when nothing more will come.
    pub end: Option<Result<Ended, KernelError>>,
}

impl Flight {
    fn new(provider: &str, (run_id, lease_epoch): (&str, i64), cord: Cord) -> Self {
        Self {
            provider: provider.to_owned(),
            run_id: run_id.to_owned(),
            lease_epoch,
            cord,
            state: Mutex::new(State {
                head: None,
                is_head_told: false,
                has_begun: false,
                data: VecDeque::new(),
                refusal: Vec::new(),
                end: None,
                asked: Instant::now(),
            }),
            changed: Condvar::new(),
        }
    }

    /// Does the work of this request and keeps its end. It has one also when the work breaks down.
    fn fly(&self, work: impl FnOnce(&Self) -> Result<Ended, KernelError>) {
        let place = Place(self);
        self.finish(work(self));
        drop(place);
    }

    /// Ends the request now. What has come so far can still be taken.
    pub fn stop(&self) {
        self.cord.pull();
        self.changed.notify_all();
    }

    /// Whether the provider has refused the request because it was longer than the window of the model. Only its own words say that.
    #[must_use]
    pub fn was_too_long(&self) -> bool {
        says_too_long(&String::from_utf8_lossy(&locked(&self.state).refusal))
    }

    /// The next part of the answer. It waits until there is one, until the end, or so long.
    /// A worker that was killed waits no more, and then nothing is taken out: it may come back within its grace.
    pub fn take(&self, most: usize, wait: Duration, is_gone: &dyn Fn() -> bool) -> Piece {
        let deadline = Instant::now() + wait;
        let mut state = locked(&self.state);
        loop {
            if is_gone() {
                return Piece {
                    head: None,
                    data: Vec::new(),
                    end: None,
                };
            }
            state.asked = Instant::now();
            let left = deadline.saturating_duration_since(Instant::now());
            let has_news = !state.data.is_empty()
                || state.end.is_some()
                || (state.head.is_some() && !state.is_head_told);
            if has_news || left.is_zero() {
                break;
            }
            state = self
                .changed
                .wait_timeout(state, left.min(LOOK))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        let count = state.data.len().min(most);
        let data: Vec<u8> = state.data.drain(..count).collect();
        let is_all = state.data.is_empty();
        let end = state
            .end
            .as_ref()
            .filter(|_| is_all)
            .map(|(_, end)| end.clone());
        let head = state.head.clone();
        state.is_head_told = head.is_some();
        drop(state);
        self.changed.notify_all();
        Piece { head, data, end }
    }

    /// Keeps what came. It waits while the worker has enough to read.
    fn put(&self, shown: Shown) -> Result<(), TrustError> {
        let mut state = locked(&self.state);
        match shown {
            Shown::Head { status, headers } => state.head = Some((status, headers)),
            Shown::Data(data) => {
                while state.data.len() >= MOST_WAITING && !self.cord.is_pulled() {
                    state = self
                        .changed
                        .wait_timeout(state, Duration::from_millis(500))
                        .unwrap_or_else(PoisonError::into_inner)
                        .0;
                }
                let is_refusal = matches!(state.head, Some((400..=499, _)));
                let room = MOST_OF_REFUSAL.saturating_sub(state.refusal.len());
                if is_refusal && room > 0 {
                    let part = &data[..data.len().min(room)];
                    state.refusal.extend_from_slice(part);
                }
                state.has_begun |= !data.is_empty();
                state.data.extend(data);
            }
        }
        drop(state);
        self.changed.notify_all();
        if self.cord.is_pulled() {
            return Err(TrustError::new(Code::Internal, "the request was stopped"));
        }
        Ok(())
    }

    fn finish(&self, end: Result<Ended, KernelError>) {
        locked(&self.state).end = Some((Instant::now(), end));
        self.changed.notify_all();
    }

    fn has_ended(&self) -> bool {
        locked(&self.state).end.is_some()
    }
}

/// One of the few places that a run has for its requests. Whatever happens to the thread of the request, it is given back.
struct Place<'a>(&'a Flight);

impl Drop for Place<'_> {
    fn drop(&mut self) {
        if !self.0.has_ended() {
            self.0.finish(Err(KernelError::internal()));
        }
    }
}

/// The connection broke. The same request may work a moment later, and nobody knows whether the provider has counted this one.
fn broken(message: &str) -> KernelError {
    KernelError {
        retry: Retry::Safe,
        ..KernelError::new(-32005, "ERR_PROVIDER_CONNECTION", short(message))
    }
}

/// The requests to one provider that have not ended.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Load {
    pub open: usize,
    /// Those of them of whose answer nothing has come: they wait behind others, or the model still reads.
    pub waiting: usize,
}

/// A request that a run sends itself, to a server on this computer that wants no key. The kernel knows of it what the run says.
#[derive(Debug)]
struct Own {
    provider: String,
    run_id: String,
    lease_epoch: i64,
    has_begun: bool,
}

/// All requests: those that the kernel sends, by their ID, and those that the runs send themselves, by their reservation.
#[derive(Debug, Default)]
pub struct Flights(
    Mutex<BTreeMap<String, Arc<Flight>>>,
    Mutex<BTreeMap<String, Own>>,
);

/// What a thread does for its request: it sends it, and shows what comes.
type Work = Box<
    dyn FnOnce(&Http, &mut dyn FnMut(Shown) -> Result<(), TrustError>) -> Result<Ended, TrustError>
        + Send,
>;

impl Flights {
    /// What each provider works on now, by its name. One without a request is not there.
    #[must_use]
    pub fn now(&self) -> BTreeMap<String, Load> {
        let mut loads: BTreeMap<String, Load> = BTreeMap::new();
        for flight in locked(&self.0).values() {
            let state = locked(&flight.state);
            if state.end.is_none() {
                let load = loads.entry(flight.provider.clone()).or_default();
                load.open += 1;
                load.waiting += usize::from(!state.has_begun);
            }
        }
        for own in locked(&self.1).values() {
            let load = loads.entry(own.provider.clone()).or_default();
            load.open += 1;
            load.waiting += usize::from(!own.has_begun);
        }
        loads
    }

    /// A run has sent a request itself. More of them than the kernel would send are not counted. `is_open` says whether its reservation stands
    /// open. It is asked once more when the request is in the list: a settlement that came in between has found nothing to take out.
    pub fn sent_by_run(
        &self,
        whose: (&str, i64),
        entry_id: &str,
        provider: &str,
        is_open: impl Fn() -> Result<bool, KernelError>,
    ) -> Result<bool, KernelError> {
        if !is_open()? {
            return Ok(false);
        }
        self.count(whose, entry_id, provider);
        let is_still_open = is_open();
        if !matches!(is_still_open, Ok(true)) {
            self.settled(entry_id);
        }
        is_still_open
    }

    fn count(&self, whose: (&str, i64), entry_id: &str, provider: &str) {
        let mut all = locked(&self.1);
        let of_run = all.values().filter(|own| own.run_id == whose.0).count();
        if of_run < MOST_OF_RUN && all.len() < MOST {
            all.entry(entry_id.to_owned()).or_insert_with(|| Own {
                provider: provider.to_owned(),
                run_id: whose.0.to_owned(),
                lease_epoch: whose.1,
                has_begun: false,
            });
        }
    }

    /// The first word of such a request is there. False when nobody knows it: it can be settled already.
    pub fn begun_by_run(&self, whose: (&str, i64), entry_id: &str) -> bool {
        let mut all = locked(&self.1);
        let own = all
            .get_mut(entry_id)
            .filter(|own| (own.run_id.as_str(), own.lease_epoch) == whose);
        own.map(|own| own.has_begun = true).is_some()
    }

    /// Its reservation is settled, or the kernel sends it: it is no request of the run any more.
    pub fn settled(&self, entry_id: &str) {
        locked(&self.1).remove(entry_id);
    }

    /// A request of this run and this lease.
    pub fn get(
        &self,
        run_id: &str,
        lease_epoch: i64,
        request_id: &str,
    ) -> Result<Arc<Flight>, KernelError> {
        locked(&self.0)
            .get(request_id)
            .filter(|flight| flight.run_id == run_id && flight.lease_epoch == lease_epoch)
            .map(Arc::clone)
            .ok_or_else(|| LedgerError::NotFound("request".into()).into())
    }

    /// Sends a request on a thread of its own and gives its ID. A request that the broker refuses is refused when its answer is asked for.
    /// `pay` gives the request, and it is asked only when there is a place: a reservation is used up by a request that can leave.
    pub fn begin(
        app: &Arc<App>,
        whose: (&str, i64),
        provider: &str,
        http: Http,
        pay: impl FnOnce() -> Result<(Broker, ProviderRequest), KernelError>,
    ) -> Result<String, KernelError> {
        let flight = Arc::new(Flight::new(provider, whose, http.cord()));
        let id = format!("req-{:032x}", random::<u128>());
        app.flights.keep_a_place(&id, &flight)?;
        // The place is there before the lock is given back, so nobody waits for a write of the ledger.
        let begun = pay().and_then(|(broker, request)| {
            let work = move |http: &Http, show: &mut dyn FnMut(Shown) -> Result<(), TrustError>| {
                broker.send(&request, http, show).map(Ended::from)
            };
            Self::leave(app, &flight, http, "provider", Box::new(work))
        });
        if begun.is_err() {
            locked(&app.flights.0).remove(&id);
        }
        begun.map(|()| id)
    }

    /// Sends a message to a server of tools in the same way. These have a list of their own: a stream that a server keeps open takes no place
    /// from the requests to a model.
    pub fn begin_message(
        app: &Arc<App>,
        whose: (&str, i64),
        server: &str,
        http: Http,
        work: impl FnOnce(
            &Http,
            &mut dyn FnMut(Shown) -> Result<(), TrustError>,
        ) -> Result<ServerReceipt, TrustError>
        + Send
        + 'static,
    ) -> Result<String, KernelError> {
        let flight = Arc::new(Flight::new(server, whose, http.cord()));
        let id = format!("msg-{:032x}", random::<u128>());
        app.messages.keep_a_place(&id, &flight)?;
        let work: Work = Box::new(move |http, show| work(http, show).map(Ended::from));
        let begun = Self::leave(app, &flight, http, "server of tools", work);
        if begun.is_err() {
            locked(&app.messages.0).remove(&id);
        }
        begun.map(|()| id)
    }

    fn keep_a_place(&self, id: &str, flight: &Arc<Flight>) -> Result<(), KernelError> {
        let mut all = locked(&self.0);
        let running = || all.values().filter(|one| !one.has_ended());
        let of_run = running().filter(|one| one.run_id == flight.run_id).count();
        if of_run >= MOST_OF_RUN || running().count() >= MOST {
            return Err(KernelError::paused(
                "as many requests as the kernel allows wait for an answer now",
            ));
        }
        forget_the_oldest(&mut all, &flight.run_id);
        all.insert(id.to_owned(), Arc::clone(flight));
        Ok(())
    }

    fn leave(
        app: &Arc<App>,
        flight: &Arc<Flight>,
        http: Http,
        what: &'static str,
        work: Work,
    ) -> Result<(), KernelError> {
        let own = Arc::clone(flight);
        let own_app = Arc::clone(app);
        thread::Builder::new()
            .name("provider".to_owned())
            .spawn(move || {
                own.fly(|own| {
                    let sent = work(&http, &mut |shown| own.put(shown));
                    let end = sent.map_err(|error| {
                        // A refusal comes before anything is sent, and it has a code of its own.
                        match error.code() {
                            Code::Internal => broken(error.message()),
                            _ => error.into(),
                        }
                    });
                    crate::logs::line(&own_app.home, &line_of(what, &own.provider, &end));
                    end
                });
            })
            .map_err(|_| KernelError::internal())?;
        Ok(())
    }

    /// Called again and again by the loop of the server: ends what nobody asks for any more and what outlived its run. The ledger is asked while
    /// no list is held, because it can be busy with a long page, and whoever sends or settles waits for nobody's page.
    pub fn look(&self, ledger: &Ledger, workers: &Workers) {
        let flying: Vec<Arc<Flight>> = {
            let mut all = locked(&self.0);
            all.retain(|_, flight| {
                let state = locked(&flight.state);
                state
                    .end
                    .as_ref()
                    .is_none_or(|(at, _)| at.elapsed() < REMEMBERED)
            });
            let flying = all.values().filter(|flight| !flight.has_ended());
            flying.map(Arc::clone).collect()
        };
        let is_over = |run_id: &str, lease_epoch: i64| {
            runs::get(ledger, run_id)
                .is_ok_and(|run| runs::is_terminal(run.state) || run.lease_epoch != lease_epoch)
        };
        // A worker that is killed stops and settles nothing, and its run can stay open for hours.
        let now = Instant::now();
        for flight in flying {
            let is_forgotten = locked(&flight.state).asked.elapsed() >= FORGOTTEN;
            let is_lost = workers.lost(&flight.run_id, flight.lease_epoch, now);
            if is_forgotten || is_lost || is_over(&flight.run_id, flight.lease_epoch) {
                flight.stop();
            }
        }
        let own: Vec<(String, String, i64)> = locked(&self.1)
            .iter()
            .map(|(entry_id, own)| (entry_id.clone(), own.run_id.clone(), own.lease_epoch))
            .collect();
        for (entry_id, run_id, lease_epoch) in own {
            if workers.lost(&run_id, lease_epoch, now) || is_over(&run_id, lease_epoch) {
                self.settled(&entry_id);
            }
        }
    }
}

/// Makes room for one more request of this run.
fn forget_the_oldest(all: &mut BTreeMap<String, Arc<Flight>>, run_id: &str) {
    let mut ended: Vec<(Instant, String)> = all
        .iter()
        .filter(|(_, flight)| flight.run_id == run_id)
        .filter_map(|(id, flight)| Some((locked(&flight.state).end.as_ref()?.0, id.clone())))
        .collect();
    ended.sort_unstable();
    for (_, id) in ended.iter().rev().skip(MOST_ENDED) {
        all.remove(id);
    }
}

/// For the log: who was asked and how much, and nothing of what was said.
fn line_of(what: &str, alias: &str, end: &Result<Ended, KernelError>) -> String {
    match end {
        Ok(ended) => format!(
            "{what} {alias} answered status={} sent_bytes={} got_bytes={} most_micro_usd={}",
            ended.status, ended.request_bytes, ended.answer_bytes, ended.most_micro_usd
        ),
        Err(error) => format!("{what} {alias} gave no whole answer code={}", error.code),
    }
}

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test stops at the first surprise"
)]
mod tests {
    use super::*;
    use harness_ledger::{RandomIds, SystemClock};
    use std::cell::Cell;
    use std::sync::mpsc::channel;

    /// A run says that it has sent a request, and in the same moment another connection settles it. The settlement has found nothing to take
    /// out, so the request would count until the end of the run.
    #[test]
    fn a_request_that_was_settled_while_it_was_counted_does_not_stay() {
        let flights = Flights::default();
        let whose = ("run-1", 1);
        let asked = Cell::new(0);
        let settled_meanwhile = || {
            asked.set(asked.get() + 1);
            if asked.get() == 1 {
                flights.settled("entry-1");
            }
            Ok(asked.get() == 1)
        };
        let is_counted = flights.sent_by_run(whose, "entry-1", "here", settled_meanwhile);
        assert_eq!((is_counted.unwrap(), flights.now().len()), (false, 0));
        assert!(
            flights
                .sent_by_run(whose, "entry-2", "here", || Ok(true))
                .unwrap()
        );
        assert_eq!(
            flights.now()["here"],
            Load {
                open: 1,
                waiting: 1
            }
        );
    }

    /// The list is as long as the kernel allows for its own requests, and what is not counted can be settled and begun like the others.
    #[test]
    fn the_list_of_requests_has_an_end_for_one_run_and_for_all() {
        let flights = Flights::default();
        for (run, entry) in (0..20).flat_map(|run| (0..20).map(move |entry| (run, entry))) {
            let (run_id, entry_id) = (format!("run-{run}"), format!("entry-{run}-{entry}"));
            let whose = (run_id.as_str(), 1);
            assert!(
                flights
                    .sent_by_run(whose, &entry_id, "here", || Ok(true))
                    .unwrap()
            );
            assert_eq!(flights.begun_by_run(whose, &entry_id), run < 8 && entry < 8);
            if (run, entry) == (0, 19) {
                assert_eq!(flights.now()["here"].open, MOST_OF_RUN);
            }
        }
        let all = Load {
            open: MOST,
            waiting: 0,
        };
        assert_eq!(flights.now()["here"], all);
    }

    /// The ledger has one connection for reading. While a long page is read, the look of the server waits for it, and nobody else may wait for
    /// the look: not a settlement, not a new request, and not the monitor.
    #[test]
    fn nobody_waits_for_the_look_while_the_look_waits_for_the_ledger() {
        let folder = tempfile::tempdir().unwrap();
        let place = folder.path().join("ledger.db");
        let ledger = Ledger::open(&place, Arc::new(SystemClock), Arc::new(RandomIds)).unwrap();
        let flights = Flights::default();
        flights
            .sent_by_run(("run-1", 1), "entry-1", "here", || Ok(true))
            .unwrap();
        let cord = Http::with_roots("harness/0", &[]).cord();
        let flight = Arc::new(Flight::new("cloud", ("run-2", 1), cord));
        flights.keep_a_place("req-1", &flight).unwrap();
        // Both workers live, so the look has to ask the ledger about them. Lost ones are settled without a question.
        let workers = Workers::default();
        for run_id in ["run-1", "run-2"] {
            workers.expect(run_id, 1, Instant::now());
        }
        let (reads, is_reading) = channel();
        let (done, is_done) = channel::<()>();
        let (answers, answered) = channel();
        thread::scope(|scope| {
            let held = &ledger;
            scope.spawn(move || {
                held.read(|_| {
                    reads.send(()).unwrap();
                    is_done.recv_timeout(Duration::from_secs(60)).ok();
                    Ok(())
                })
            });
            is_reading.recv().unwrap();
            scope.spawn(|| flights.look(&ledger, &workers));
            thread::sleep(Duration::from_millis(300));
            scope.spawn(|| {
                let open = flights.now().len();
                flights.settled("entry-1");
                let found = flights.get("run-2", 1, "req-1").is_ok();
                answers.send((open, found)).unwrap();
            });
            let answer = answered.recv_timeout(Duration::from_secs(10));
            done.send(()).unwrap();
            assert_eq!(answer, Ok((2, true)));
        });
    }

    #[test]
    fn a_provider_says_in_its_own_letters_that_a_request_was_too_long() {
        for words in [
            "Prompt is too long: 210000 tokens > 200000 maximum",
            "The input token count (1048577) exceeds the maximum",
            "the request exceeds the available CONTEXT SIZE",
            "CONTEXT_LENGTH_EXCEEDED",
        ] {
            assert!(says_too_long(words), "{words}");
        }
        for words in [
            "",
            "the name of the model is too long",
            "Rate limit reached",
        ] {
            assert!(!says_too_long(words), "{words}");
        }
    }

    /// Its connection is closed, so what is taken out now reaches nobody. The worker may come back within its grace and ask again.
    #[test]
    fn a_worker_that_is_gone_takes_nothing_out_of_the_answer() {
        let cord = Http::with_roots("harness/0", &[]).cord();
        let flight = Flight::new("cloud", ("run-1", 1), cord);
        let headers = Vec::new();
        flight
            .put(Shown::Head {
                status: 200,
                headers,
            })
            .unwrap();
        flight
            .put(Shown::Data(b"the first words".to_vec()))
            .unwrap();
        flight.finish(Err(KernelError::internal()));
        let lost = flight.take(64, Duration::ZERO, &|| true);
        assert!(lost.head.is_none() && lost.data.is_empty() && lost.end.is_none());
        let again = flight.take(64, Duration::ZERO, &|| false);
        assert_eq!(again.head, Some((200, Vec::new())));
        assert_eq!(again.data, b"the first words");
        assert!(again.end.is_some());
    }

    /// A request without an end holds one of the few places of its run for ever, and its worker waits for nothing.
    #[test]
    fn a_request_whose_thread_breaks_down_has_ended() {
        let flight = Arc::new(Flight::new(
            "cloud",
            ("run-1", 1),
            Http::with_roots("harness/0", &[]).cord(),
        ));
        let own = Arc::clone(&flight);
        let thread = thread::spawn(move || own.fly(|_| panic!("a mistake in the kernel")));
        assert!(thread.join().is_err());
        assert!(flight.has_ended());
        let Piece { end, .. } = flight.take(1, Duration::ZERO, &|| false);
        assert_eq!(end.unwrap().unwrap_err().code, "ERR_INTERNAL");
    }
}
