//! The app while it runs. One thread holds the harness and waits for its answers; the main thread draws, and never waits for anything but
//! the person.
use crate::menu::{self, Tray};
use crate::native::{self, SystemNotifier, Words};
use crate::window::{self, LABEL, Look, Shown, Wish};
use desktop_core::child::Launch;
use desktop_core::language::Language;
use desktop_core::lock;
use desktop_core::notify::{self, Notifier};
use desktop_core::pages::{PAGE, SCHEME};
use desktop_core::program::{ENV_NAME, Sources, path_for_child, resolve};
use desktop_core::refusal::{self, Reason};
use desktop_core::settings::{self, Settings};
use desktop_core::supervisor::Supervisor;
use desktop_core::tray::{Act, State, asks_first, lines, question};
use harness_protocol::brand;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, Url};

/// The kernel may have to start first, and on a busy computer that takes its time.
pub const START: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_millis(500);
const LOOK_EVERY: Duration = Duration::from_secs(3);
/// So long the end of the program waits for the end of its child.
const LAST_WAIT: Duration = Duration::from_secs(10);

enum Order {
    /// Shows the window. A harness that is not there is started, because the person has asked for it.
    Open,
    /// The same page with a new code.
    SignIn,
    /// Ends the page and starts it again, in the folder that the person has just chosen.
    Restart,
    Act(Act),
    Leave {
        address: String,
        shown: String,
    },
    /// Says first what goes on without the window.
    Quit,
    End(Option<Sender<()>>),
}

struct Desk {
    app_home: PathBuf,
    language: Language,
    shown: Shown,
    orders: Sender<Order>,
    settings: Mutex<Settings>,
    state: Mutex<State>,
    tray: Mutex<Option<Tray>>,
    is_asking: AtomicBool,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Desk {
    fn order(&self, order: Order) {
        // intentionally ignored: after the last order nobody listens, because the program ends
        let _ = self.orders.send(order);
    }

    fn say(&self) {
        if let Some(tray) = &*held(&self.tray) {
            // intentionally ignored: a line of the menu that cannot be written now is written at the next look
            let _ = tray.say(&held(&self.state), &held(&self.settings));
        }
    }

    fn look(self: &Arc<Self>) -> Look {
        let desk = Arc::clone(self);
        Look {
            is_seen: true,
            wish: Arc::new(move |wish| match wish {
                Wish::Again => desk.order(Order::Open),
                // One question at a time, however many addresses a page wants to open.
                Wish::Outside { address, shown } => {
                    if !desk.is_asking.swap(true, Ordering::SeqCst) {
                        desk.order(Order::Leave { address, shown });
                    }
                }
            }),
            titled: Arc::new(|_title| {}),
        }
    }

    fn change_settings(&self, change: impl FnOnce(&mut Settings)) {
        let mut settings = held(&self.settings);
        change(&mut settings);
        if let Err(error) = settings::write(&self.app_home, &settings) {
            eprintln!("the settings of the window cannot be written: {error}");
        }
    }
}

pub fn run(app_home: PathBuf) -> ExitCode {
    let (orders, received) = channel();
    let desk = Arc::new(Desk {
        language: native::language(),
        settings: Mutex::new(settings::read(&app_home)),
        app_home,
        shown: Shown::default(),
        orders,
        state: Mutex::new(State::UNKNOWN),
        tray: Mutex::new(None),
        is_asking: AtomicBool::new(false),
    });
    let (page, language) = (desk.shown.clone(), desk.language);
    let (for_setup, for_menu, for_events) = (Arc::clone(&desk), Arc::clone(&desk), desk);
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol(SCHEME, move |_app, request| page.serve(&request, language))
        .menu(move |app| menu::top(app, language))
        .on_menu_event(move |app, event| chosen(app, &for_menu, event.id().as_ref()))
        .setup(move |app| {
            let handle = app.handle().clone();
            let tray = Tray::build(&handle, language, &held(&for_setup.settings))?;
            *held(&for_setup.tray) = Some(tray);
            window::show(&handle, &for_setup.shown, PAGE, &for_setup.look())?;
            for_setup.order(Order::Open);
            thread::spawn(move || work(&handle, &for_setup, &received));
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            eprintln!("the window cannot open: {error}");
            return ExitCode::from(1);
        }
    };
    app.run(move |_app, event| match event {
        RunEvent::Reopen { .. } => for_events.order(Order::Open),
        // The last window has closed.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            api.prevent_exit();
            if !held(&for_events.settings).stays_in_menu_bar {
                for_events.order(Order::Quit);
            }
        }
        RunEvent::Exit => {
            let (done, waits) = channel();
            for_events.order(Order::End(Some(done)));
            // intentionally ignored: after so long the child gets the end of its stdin with the end of this program
            let _ = waits.recv_timeout(LAST_WAIT);
        }
        _ => {}
    });
    ExitCode::SUCCESS
}

/// Somebody has chosen a line of a menu.
fn chosen(app: &AppHandle, desk: &Arc<Desk>, id: &str) {
    let word = |en: &'static str, el: &'static str| match desk.language {
        Language::En => en,
        Language::El => el,
    };
    match id {
        menu::OPEN => desk.order(Order::Open),
        menu::SIGN_IN => desk.order(Order::SignIn),
        menu::QUIT => desk.order(Order::Quit),
        menu::STAYS => {
            desk.change_settings(|settings| {
                settings.stays_in_menu_bar = !settings.stays_in_menu_bar
            });
        }
        menu::FOLDER => {
            let message = word(
                "New work begins in this folder.",
                "Η νέα δουλειά ξεκινά σε αυτόν τον φάκελο.",
            );
            if let Some(folder) = native::choose_folder(message, word("Choose", "Επιλογή")) {
                desk.change_settings(|settings| settings.project = Some(folder));
                desk.order(Order::Restart);
            }
        }
        _ => {
            let known = lines(
                &held(&desk.state),
                held(&desk.settings).notifications,
                desk.language,
            );
            let act = menu::line_number(id)
                .and_then(|number| known.get(number))
                .and_then(|line| line.act);
            if let Some(act) = act {
                act_on(app, desk, act);
            }
        }
    }
    desk.say();
}

fn act_on(_app: &AppHandle, desk: &Arc<Desk>, act: Act) {
    let (yes, no) = match desk.language {
        Language::En => ("Turn on", "Cancel"),
        Language::El => ("Ναι", "Άκυρο"),
    };
    let text = question(act, desk.language);
    let is_wanted = !asks_first(act)
        || native::ask(&Words {
            title: brand::NAME,
            text: &text,
            yes,
            no: Some(no),
        });
    if !is_wanted {
        return;
    }
    if let Act::Notify(on) = act {
        desk.change_settings(|settings| settings.notifications = on);
        if on && let Some(notifier) = SystemNotifier::new() {
            notifier.ask_the_system();
        }
        return;
    }
    desk.order(Order::Act(act));
}

/// The command that this window starts, with the words of its environment.
pub fn launch(app_home: &Path, project: Option<PathBuf>) -> Result<Launch, Reason> {
    let bundle_json = std::env::current_exe()
        .ok()
        .and_then(|program| Some(program.parent()?.parent()?.join("Resources/program.json")));
    let program = resolve(&Sources {
        env: std::env::var_os(ENV_NAME),
        bundle_json,
        app_home: Some(app_home.to_path_buf()),
    })
    .map_err(|error| refusal::of_program(&error))?;
    let folder = project
        .or_else(std::env::home_dir)
        .unwrap_or_else(|| PathBuf::from("/"));
    let mut launch = Launch::web(&program, &folder, app_home);
    let path = path_for_child(std::env::var("PATH").ok().as_deref(), Path::new("/etc"));
    launch.env.push(("PATH".into(), path.into()));
    Ok(launch)
}

/// The one thread that speaks to the harness.
struct Worker<'a> {
    app: &'a AppHandle,
    desk: &'a Arc<Desk>,
    running: Option<Supervisor>,
    notifier: Option<SystemNotifier>,
    opened: u64,
}

fn work(app: &AppHandle, desk: &Arc<Desk>, orders: &Receiver<Order>) {
    let mut worker = Worker {
        app,
        desk,
        running: None,
        notifier: SystemNotifier::new(),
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
            Some(Order::Open) => worker.open(false),
            Some(Order::SignIn) => worker.open(true),
            Some(Order::Restart) => {
                drop(worker.running.take());
                worker.open(true);
            }
            Some(Order::Act(act)) => worker.act(act),
            Some(Order::Leave { address, shown }) => worker.leave(address, shown),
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
            None => {}
        }
        if lock::was_asked_to_show(&desk.app_home) {
            worker.open(false);
        }
        if is_look_due {
            worker.look();
            looked = Some(Instant::now());
        }
    }
}

impl Worker<'_> {
    /// `is_fresh` brings the page in again although it is there: with a new code, on the place where it is.
    fn open(&mut self, is_fresh: bool) {
        let has_child = self.running.as_mut().is_some_and(Supervisor::has_child);
        let window = self.app.get_webview_window(LABEL);
        if has_child
            && !is_fresh
            && let Some(window) = &window
        {
            window::to_front(window);
            return;
        }
        if !has_child {
            self.running = None;
            self.desk.shown.starting();
            self.show(PAGE.to_string());
            let project = held(&self.desk.settings).project.clone();
            let begun = launch(&self.desk.app_home, project).and_then(|launch| {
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
                let place = window
                    .filter(|_| has_child)
                    .and_then(|window| window.url().ok());
                self.show(with_place(&address, place.as_ref(), self.opened));
            }
            Err(_) => self.refuse(Reason::Unknown),
        }
    }

    fn refuse(&self, reason: Reason) {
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
        let (state, notices) = match &mut self.running {
            Some(running) => {
                let look = running.look();
                (look.state, look.notices)
            }
            None => (State::UNKNOWN, Vec::new()),
        };
        let is_new = std::mem::replace(&mut *held(&self.desk.state), state) != state;
        if is_new {
            let desk = Arc::clone(self.desk);
            self.on_main(move |_| desk.say());
        }
        if held(&self.desk.settings).notifications
            && let Some(notifier) = &mut self.notifier
        {
            for notice in notices {
                if let Err(error) = notifier.tell(&notify::words(notice, self.desk.language)) {
                    eprintln!("a notification was not shown: {error}");
                }
            }
        }
    }

    fn act(&mut self, act: Act) {
        let is_done = self
            .running
            .as_mut()
            .is_some_and(|running| running.act(act).is_ok());
        if !is_done {
            let text = match self.desk.language {
                Language::En => "It was not done. The page says more.",
                Language::El => "Δεν έγινε. Η σελίδα λέει περισσότερα.",
            };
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

    fn say_what_goes_on(&mut self) {
        let count = self
            .running
            .as_mut()
            .and_then(Supervisor::open_work)
            .unwrap_or(0);
        let desk = Arc::clone(self.desk);
        self.on_main(move |_| {
            let (command, language) = (brand::COMMAND, desk.language);
            let text = match (count, language) {
                (0, _) => None,
                (1, Language::En) => Some(format!(
                    "One task goes on without the window. In a terminal, \"{command} runs\" shows it."
                )),
                (_, Language::En) => Some(format!(
                    "{count} tasks go on without the window. In a terminal, \"{command} runs\" shows them."
                )),
                (1, Language::El) => Some(format!(
                    "Μία δουλειά συνεχίζει χωρίς το παράθυρο. Στο τερματικό, η εντολή «{command} runs» τη δείχνει."
                )),
                (_, Language::El) => Some(format!(
                    "{count} δουλειές συνεχίζουν χωρίς το παράθυρο. Στο τερματικό, η εντολή «{command} runs» τις δείχνει."
                )),
            };
            if let Some(text) = text {
                tell(&text);
            }
            desk.order(Order::End(None));
        });
    }
}

fn tell(text: &str) {
    native::ask(&Words {
        title: brand::NAME,
        text,
        yes: "OK",
        no: None,
    });
}

/// The address with the new code, at the place where the page is. The number makes it another address each time: with a new fragment
/// alone the page would not load again.
fn with_place(address: &str, place: Option<&Url>, number: u64) -> String {
    let Ok(mut url) = Url::parse(address) else {
        return address.to_string();
    };
    if let Some(place) = place.filter(|place| place.origin() == url.origin()) {
        url.set_path(place.path());
        url.set_query(Some(&format!("opened={number}")));
    }
    url.to_string()
}
