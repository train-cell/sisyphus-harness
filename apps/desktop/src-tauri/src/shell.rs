//! The app while it runs: its menus, what the person chooses there, and the end. The thread that speaks to the harness is in `work.rs`, and
//! this one draws and never waits for anything but the person.
use crate::menu::{self, Tray};
use crate::native::{self, SystemNotifier, Words};
use crate::window::{self, Look, Shown, Wish};
use crate::work::work;
use desktop_core::child::{Ending, Launch};
use desktop_core::language::Language;
use desktop_core::link;
use desktop_core::pages::{PAGE, SCHEME};
use desktop_core::program::{ENV_NAME, HOMEBREW, Sources, path_for_child, resolve};
use desktop_core::refusal::{self, Reason};
use desktop_core::settings::{self, Settings, work_folder};
use desktop_core::tray::{Act, State, asks_first, lines, question};
use harness_protocol::brand;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, RunEvent};

/// The kernel may have to start first, and on a busy computer that takes its time.
pub const START: Duration = Duration::from_secs(60);
/// So long the end of the program waits for the end of its child.
const LAST_WAIT: Duration = Duration::from_secs(10);

pub enum Order {
    /// Shows the window. A harness that is not there is started, because the person has asked for it.
    Open,
    /// Shows a conversation, by its ID. Somebody has followed a link to it.
    Conversation(String),
    /// The same page with a new code.
    SignIn,
    /// Ends the page and starts it again, in the folder that the person has just chosen.
    Restart,
    Act(Act),
    Leave {
        address: String,
        shown: String,
    },
    /// Somebody has followed a link that opens nothing.
    Damaged,
    /// Says first what goes on without the window.
    Quit,
    End(Option<Sender<()>>),
}

pub struct Desk {
    pub app_home: PathBuf,
    pub language: Language,
    pub shown: Shown,
    orders: Sender<Order>,
    pub settings: Mutex<Settings>,
    pub state: Mutex<State>,
    tray: Mutex<Option<Tray>>,
    pub is_asking: AtomicBool,
    /// Whether the person has quit. From then on no window is opened, and nobody waits for a harness that is on its way.
    pub ending: Ending,
}

pub fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Desk {
    pub fn order(&self, order: Order) {
        // intentionally ignored: after the last order nobody listens, because the program ends
        let _ = self.orders.send(order);
    }

    /// The end begins at once, also when the harness is just starting.
    fn quit(&self) {
        self.ending.begin();
        self.order(Order::Quit);
    }

    pub fn say(&self) {
        if let Some(tray) = &*held(&self.tray) {
            // intentionally ignored: a line of the menu that cannot be written now is written at the next look
            let _ = tray.say(&held(&self.state), &held(&self.settings));
        }
    }

    pub fn look(self: &Arc<Self>) -> Look {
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
        ending: Ending::default(),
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
        .build(crate::context());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            eprintln!("the window cannot open: {error}");
            return ExitCode::from(1);
        }
    };
    app.run(move |_app, event| match event {
        RunEvent::Reopen { .. } => for_events.order(Order::Open),
        RunEvent::Opened { urls } => {
            // One link is one wish. Whoever sends many at once gets the first, so nobody can fill the screen with questions.
            match urls.first().map(|url| link::conversation(url.as_str())) {
                Some(Some(id)) => for_events.order(Order::Conversation(id.to_string())),
                Some(None) if !for_events.is_asking.swap(true, Ordering::SeqCst) => {
                    for_events.order(Order::Damaged);
                }
                _ => {}
            }
        }
        // The last window has closed.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            api.prevent_exit();
            if !held(&for_events.settings).stays_in_menu_bar {
                for_events.quit();
            }
        }
        RunEvent::Exit => {
            for_events.ending.begin();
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
    // The system turns the mark of a line at the click. Until the harness has said yes, it stands for what holds now.
    desk.say();
    match id {
        menu::OPEN => desk.order(Order::Open),
        menu::SIGN_IN => desk.order(Order::SignIn),
        menu::QUIT => desk.quit(),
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
        homebrew: HOMEBREW.map(PathBuf::from).to_vec(),
    })
    .map_err(|error| refusal::of_program(&error))?;
    let folder = work_folder(project.as_deref(), std::env::home_dir());
    let mut launch = Launch::web(&program, &folder, app_home);
    let path = path_for_child(std::env::var("PATH").ok().as_deref(), Path::new("/etc"));
    launch.env.push(("PATH".into(), path.into()));
    Ok(launch)
}

pub fn tell(text: &str) {
    native::ask(&Words {
        title: brand::NAME,
        text,
        yes: "OK",
        no: None,
    });
}
