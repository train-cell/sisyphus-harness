//! The web view: which address it may show, and what happens with every other one. It keeps nothing on the disk, so a session ends with it.
use crate::native::{self, Words};
use desktop_core::address::{Navigation, Origin, navigation};
use desktop_core::language::Language;
use desktop_core::link::words_to_go;
use desktop_core::pages::{AGAIN, PAGE, POLICY, SCHEME, refusal, starting};
use desktop_core::refusal::Reason;
use harness_protocol::brand;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use tauri::http::{Request, Response};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "main";

/// What the window shows at this moment. Its web view asks here for every address.
#[derive(Clone, Default)]
pub struct Shown {
    what: Arc<Mutex<What>>,
    /// The page of the child has come in whole, and no other one is on its way.
    is_there: Arc<AtomicBool>,
}

#[derive(Default)]
enum What {
    /// The own page that says to wait.
    #[default]
    Starting,
    /// The page of the child that listens here.
    Harness(Origin),
    /// The own page, which says why there is no other one.
    Refusal(Reason),
}

/// What the person has asked for by following a link.
pub enum Wish {
    Again,
    Outside { address: String, shown: String },
}

impl Shown {
    fn now(&self, what: What) {
        self.is_there.store(false, Ordering::SeqCst);
        *self.what.lock().unwrap_or_else(PoisonError::into_inner) = what;
    }

    pub fn starting(&self) {
        self.now(What::Starting);
    }

    pub fn harness(&self, origin: Origin) {
        self.now(What::Harness(origin));
    }

    pub fn refusal(&self, reason: Reason) {
        self.now(What::Refusal(reason));
    }

    /// A page begins to come in, or it is there.
    fn loads(&self, url: &Url, event: PageLoadEvent) {
        let is_child = match &*self.what.lock().unwrap_or_else(PoisonError::into_inner) {
            What::Harness(origin) => navigation(origin, url.as_str()) == Navigation::Stay,
            What::Starting | What::Refusal(_) => false,
        };
        let is_there = is_child && matches!(event, PageLoadEvent::Finished);
        self.is_there.store(is_there, Ordering::SeqCst);
    }

    /// Whether the web view may go there. A wish is told to `wish`, and then it stays where it is.
    fn may_go(&self, url: &Url, wish: &dyn Fn(Wish)) -> bool {
        let address = url.as_str();
        match &*self.what.lock().unwrap_or_else(PoisonError::into_inner) {
            What::Starting => address == PAGE,
            What::Refusal(_) if address == PAGE => true,
            What::Refusal(_) => {
                if address == AGAIN {
                    wish(Wish::Again);
                }
                false
            }
            What::Harness(origin) => match navigation(origin, address) {
                Navigation::Stay => true,
                Navigation::Ask(shown) => {
                    wish(Wish::Outside {
                        address: address.to_string(),
                        shown,
                    });
                    false
                }
                Navigation::Refuse(_) => false,
            },
        }
    }

    /// The own page. It is served to the web view of this program and to nobody else.
    pub fn serve(&self, request: &Request<Vec<u8>>, language: Language) -> Response<Vec<u8>> {
        let is_page = *request.uri() == *PAGE;
        let page = match &*self.what.lock().unwrap_or_else(PoisonError::into_inner) {
            What::Refusal(reason) if is_page => Some(refusal(*reason, language)),
            What::Starting if is_page => Some(starting(language)),
            _ => None,
        };
        let mut answer = Response::new(page.clone().unwrap_or_default().into_bytes());
        if page.is_none() {
            *answer.status_mut() = tauri::http::StatusCode::NOT_FOUND;
        }
        for (name, value) in [
            ("content-type", "text/html; charset=utf-8"),
            ("content-security-policy", POLICY),
            ("cache-control", "no-store"),
        ] {
            if let Ok(value) = value.parse() {
                answer.headers_mut().insert(name, value);
            }
        }
        answer
    }
}

pub struct Look {
    pub is_seen: bool,
    pub wish: Arc<dyn Fn(Wish) + Send + Sync>,
    pub titled: Arc<dyn Fn(String) + Send + Sync>,
}

/// Shows this address in the window that is there, or in a new one. Without `is_seen` it is never shown and takes no focus.
pub fn show(app: &AppHandle, shown: &Shown, address: &str, look: &Look) -> Result<(), String> {
    let url = Url::parse(address).map_err(|error| error.to_string())?;
    let window = match app.get_webview_window(LABEL) {
        Some(window) => window.navigate(url).map(|()| window),
        None => open(app, shown, url, look),
    }
    .map_err(|error| error.to_string())?;
    if look.is_seen {
        to_front(&window);
    }
    Ok(())
}

/// Tells the page of the child to go to a conversation, so that it is not loaded again and keeps what somebody has typed in it. False when the
/// page is not there: whoever wants to see the conversation then has it brought in.
pub fn goes_by_itself(window: &WebviewWindow, shown: &Shown, id: &str) -> bool {
    shown.is_there.load(Ordering::SeqCst)
        && words_to_go(id).is_some_and(|words| window.eval(words).is_ok())
}

/// The window that is there goes back to the own page. When there is none, none is opened, and it does not come to the front.
pub fn back_home(app: &AppHandle) {
    let window = app.get_webview_window(LABEL);
    if let (Some(window), Ok(page)) = (window, Url::parse(PAGE))
        && let Err(error) = window.navigate(page)
    {
        eprintln!("the page of the window cannot change: {error}");
    }
}

pub fn to_front(window: &WebviewWindow) {
    for done in [window.unminimize(), window.show(), window.set_focus()] {
        // A window that has just been closed cannot come to the front. The next wish opens a new one.
        if let Err(error) = done {
            eprintln!("the window stays where it is: {error}");
        }
    }
}

/// The web view of the system calls the other computer already at the click on a link, before it asks here whether it may go there: the name is
/// looked up and a line is opened. For a window that a page wants to open it asks first. So each link that leads away becomes such a wish. A
/// link with `download` does too, and is asked about as every other one. (`--check` counts who was called.)
const LINKS: &str = r#"
for (const kind of ["click", "auxclick"]) addEventListener(kind, (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
  if (link === null || event.button > 1 || event.defaultPrevented || link.origin === location.origin) return;
  event.preventDefault();
  window.open(link.href);
});
"#;

fn open(app: &AppHandle, shown: &Shown, url: Url, look: &Look) -> tauri::Result<WebviewWindow> {
    let target = if url.scheme() == SCHEME {
        WebviewUrl::CustomProtocol(url)
    } else {
        WebviewUrl::External(url)
    };
    let (guard, wish) = (shown.clone(), look.wish.clone());
    let (other_guard, other_wish) = (shown.clone(), look.wish.clone());
    let (titled, loads) = (look.titled.clone(), shown.clone());
    WebviewWindowBuilder::new(app, LABEL, target)
        .title(brand::NAME)
        .inner_size(1240.0, 820.0)
        .min_inner_size(360.0, 480.0)
        .visible(look.is_seen)
        .focused(look.is_seen)
        .incognito(true)
        .devtools(false)
        .zoom_hotkeys_enabled(true)
        .initialization_script(LINKS)
        .on_navigation(move |url| guard.may_go(url, &*wish))
        .on_page_load(move |_window, load| loads.loads(load.url(), load.event()))
        // A link that wants a window of its own gets the question for an outside address, and never a window.
        .on_new_window(move |url, _features| {
            let _goes_nowhere = other_guard.may_go(&url, &*other_wish);
            NewWindowResponse::Deny
        })
        // Without a handler for downloads the web view stops each of them before it asks for the file.
        .on_document_title_changed(move |window, title| {
            // intentionally ignored: a window that has just been closed has no title to change
            let _ = window.set_title(&title);
            titled(title);
        })
        .build()
}

/// Shows the whole address, and only a yes gives it to the browser of the system.
pub fn ask_to_leave(address: &str, shown: &str, language: Language) {
    let (title, yes, no) = match language {
        Language::En => ("Open this address in your browser?", "Open", "Cancel"),
        Language::El => (
            "Να ανοίξει αυτή η διεύθυνση στον browser σου;",
            "Άνοιγμα",
            "Άκυρο",
        ),
    };
    let words = Words {
        title,
        text: shown,
        yes,
        no: Some(no),
    };
    if !native::ask(&words) {
        return;
    }
    // intentionally ignored: when the browser does not open, the person sees that, and the address stands in the page
    let _ = Command::new("/usr/bin/open")
        .arg("--url")
        .arg(address)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}
