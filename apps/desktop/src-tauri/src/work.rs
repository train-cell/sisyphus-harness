//! The one thread that speaks to the harness: it starts it, asks it, and hears when it has ended.
use crate::native::SystemNotifier;
use crate::shell::{Desk, Order, START, held, launch, tell};
use crate::window::{self, LABEL};
use desktop_core::link;
use desktop_core::lock;
use desktop_core::notify::{Notifier, Pace};
use desktop_core::pages::PAGE;
use desktop_core::refusal::{self, Reason};
use desktop_core::session::CallError;
use desktop_core::supervisor::Supervisor;
use desktop_core::tray::{Act, State, came_to, goes_on};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

const TICK: Duration = Duration::from_millis(500);
const LOOK_EVERY: Duration = Duration::from_secs(3);

struct Worker<'a> {
    app: &'a AppHandle,
    desk: &'a Arc<Desk>,
    running: Option<Supervisor>,
    notifier: Option<SystemNotifier>,
    pace: Pace,
    opened: u64,
}

pub fn work(app: &AppHandle, desk: &Arc<Desk>, orders: &Receiver<Order>) {
    let mut worker = Worker {
        app,
        desk,
        running: None,
        notifier: SystemNotifier::new(),
        pace: Pace::default(),
        opened: 0,
    };
    let mut looked: Option<Instant> = None;
    loop {
        let order = match orders.recv_timeout(TICK) {
            Ok(order) => Some(order),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let is_look_due = order.is_some() || looked.is_none_or(|at| at.elapsed() >= LOOK_EVERY);
        match order {
            Some(Order::Quit) => worker.say_what_goes_on(),
            Some(Order::End(done)) => {
                if let Some(running) = worker.running.take() {
                    running.quit();
                }
                match done {
                    // intentionally ignored: whoever waited has gone on without the answer
                    Some(done) => drop(done.send(())),
                    None => app.exit(0),
                }
                return;
            }
            // A switch that was pressed before the end is still turned.
            Some(Order::Act(act)) => worker.act(act),
            // From here on is everything that draws, and after the end has begun nothing is drawn any more.
            _ if desk.ending.has_begun() => {}
            Some(Order::Open) => worker.open(&Place::AsItIs),
            Some(Order::SignIn) => worker.open(&Place::Again),
            Some(Order::Conversation(id)) => worker.open(&Place::At(id)),
            Some(Order::Damaged) => worker.damaged(),
            Some(Order::Restart) => worker.restart(),
            Some(Order::Leave { address, shown }) => worker.leave(address, shown),
            None => worker.tend(),
        }
        if desk.ending.has_begun() {
            continue;
        }
        if lock::was_asked_to_show(&desk.app_home) {
            worker.open(&Place::AsItIs);
        }
        if is_look_due {
            worker.look();
            looked = Some(Instant::now());
        }
    }
}

impl Worker<'_> {
    fn open(&mut self, wanted: &Place) {
        let has_child = self.running.as_mut().is_some_and(Supervisor::has_child);
        let window = self.app.get_webview_window(LABEL);
        if has_child
            && matches!(wanted, Place::AsItIs)
            && let Some(window) = &window
        {
            window::to_front(window);
            return;
        }
        if has_child
            && let Place::At(id) = wanted
            && let Some(window) = &window
            && window::goes_by_itself(window, &self.desk.shown, id)
        {
            window::to_front(window);
            return;
        }
        if !has_child {
            self.wait_page();
            self.let_go();
            let project = held(&self.desk.settings).project.clone();
            let begun = launch(&self.desk.app_home, project).and_then(|mut launch| {
                launch.ending = self.desk.ending.clone();
                Supervisor::start(&launch, START)
                    .map_err(|error| refusal::of_child(&error, &self.desk.app_home))
            });
            match begun {
                Ok(running) => self.running = Some(running),
                Err(reason) => return self.refuse(reason),
            }
        }
        let Some(running) = &mut self.running else {
            return;
        };
        match running.page() {
            Ok(address) => {
                self.desk.shown.harness(running.origin().clone());
                self.opened += 1;
                let path = match wanted {
                    Place::At(id) => Some(link::path_of(id)),
                    Place::AsItIs | Place::Again => window
                        .filter(|_| has_child)
                        .and_then(|window| window.url().ok())
                        .filter(|place| is_of(place, &address))
                        .map(|place| place.path().to_string()),
                };
                self.show(with_place(&address, path.as_deref(), self.opened));
            }
            Err(_) => {
                // A child that gives no code is of no use. Without it "Try again" begins from the start.
                self.let_go();
                self.refuse(Reason::Unknown);
            }
        }
    }

    fn restart(&mut self) {
        // The page goes first, because its port is free for every other program when the child has ended.
        self.wait_page();
        self.let_go();
        self.open(&Place::Again);
    }

    /// Looks whether the page still has its server. When the server has ended by itself, its port is free for every other program, so the
    /// page leaves it. No window is opened for that, and none comes to the front.
    fn tend(&mut self) {
        if self
            .running
            .as_mut()
            .is_none_or(|running| running.has_child())
        {
            return;
        }
        let desk = Arc::clone(self.desk);
        desk.shown.refusal(Reason::Ended);
        self.on_main(window::back_home);
        self.let_go();
    }

    fn wait_page(&self) {
        self.desk.shown.starting();
        self.show(PAGE.to_string());
    }

    /// Without a harness nobody knows how the switches stand, and the menu bar says so at once and not only after the next start.
    fn let_go(&mut self) {
        self.now(State::UNKNOWN);
        drop(self.running.take());
    }

    fn now(&self, state: State) {
        let is_new = std::mem::replace(&mut *held(&self.desk.state), state) != state;
        if is_new {
            let desk = Arc::clone(self.desk);
            self.on_main(move |_| desk.say());
        }
    }

    /// Nobody who has quit is told that the start they gave up has not come to its end.
    fn refuse(&self, reason: Reason) {
        if self.desk.ending.has_begun() {
            return;
        }
        self.desk.shown.refusal(reason);
        self.show(PAGE.to_string());
    }

    fn show(&self, address: String) {
        let desk = Arc::clone(self.desk);
        self.on_main(move |app| {
            if let Err(error) = window::show(app, &desk.shown, &address, &desk.look()) {
                eprintln!("the window cannot open: {error}");
            }
        });
    }

    fn on_main(&self, does: impl FnOnce(&AppHandle) + Send + 'static) {
        let app = self.app.clone();
        // intentionally ignored: the main thread takes nothing any more when the program ends
        let _ = self.app.run_on_main_thread(move || does(&app));
    }

    fn look(&mut self) {
        let (state, found) = match &mut self.running {
            Some(running) => {
                let look = running.look();
                (look.state, look.notices)
            }
            None => (State::UNKNOWN, Vec::new()),
        };
        self.now(state);
        let is_wanted = held(&self.desk.settings).notifications;
        if let Some(notifier) = self.notifier.as_mut().filter(|_| is_wanted) {
            for notice in self.pace.due(&found, state.questions, Instant::now()) {
                if let Err(error) = notifier.tell(notice, self.desk.language) {
                    eprintln!("a notification was not shown: {error}");
                }
            }
        }
    }

    fn act(&mut self, act: Act) {
        let came = match &mut self.running {
            Some(running) => running.act(act),
            None => Err(CallError::SignedOut),
        };
        if let Err(error) = came {
            let text = came_to(&error, self.desk.language);
            self.on_main(move |_| tell(text));
        }
    }

    fn leave(&self, address: String, shown: String) {
        let desk = Arc::clone(self.desk);
        self.on_main(move |_| {
            window::ask_to_leave(&address, &shown, desk.language);
            desk.is_asking.store(false, Ordering::SeqCst);
        });
    }

    fn damaged(&self) {
        let desk = Arc::clone(self.desk);
        self.on_main(move |_| {
            tell(link::damaged(desk.language));
            desk.is_asking.store(false, Ordering::SeqCst);
        });
    }

    /// Without a harness there is nothing to say: the page has said already that it is not there.
    fn say_what_goes_on(&mut self) {
        let text = self
            .running
            .as_mut()
            .and_then(|running| goes_on(running.open_work(), self.desk.language));
        let desk = Arc::clone(self.desk);
        self.on_main(move |_| {
            if let Some(text) = text {
                tell(&text);
            }
            desk.order(Order::End(None));
        });
    }
}

/// Where the page is to be when the window opens.
enum Place {
    /// Where it is, and nothing is loaded again when it is there.
    AsItIs,
    /// Where it is, brought in again with a new code.
    Again,
    /// At the conversation with this ID. The page goes there by itself when it is there, and else it is brought in with a new code.
    At(String),
}

fn is_of(place: &Url, address: &str) -> bool {
    Url::parse(address).is_ok_and(|url| url.origin() == place.origin())
}

/// The address with the new code, at this path. The number makes it another address each time: with a new fragment
/// alone the page would not load again.
fn with_place(address: &str, path: Option<&str>, number: u64) -> String {
    let Ok(mut url) = Url::parse(address) else {
        return address.to_string();
    };
    if let Some(path) = path {
        url.set_path(path);
        url.set_query(Some(&format!("opened={number}")));
    }
    url.to_string()
}
