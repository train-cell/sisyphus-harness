//! The menu at the top of the screen, and the one behind the sign in the menu bar. What they say comes from `desktop-core`.
use desktop_core::language::Language;
use desktop_core::settings::Settings;
use desktop_core::tray::{Line, State, lines};
use harness_protocol::brand;
use tauri::image::Image;
use tauri::menu::{
    CheckMenuItem, Menu, MenuBuilder, MenuItem, PredefinedMenuItem as Known, SubmenuBuilder,
};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Wry};

pub const OPEN: &str = "open";
pub const SIGN_IN: &str = "sign-in";
pub const FOLDER: &str = "folder";
pub const STAYS: &str = "stays";
pub const QUIT: &str = "quit";
/// Before the number of one of the lines that `desktop-core` gives.
const LINE: &str = "line-";

pub fn line_number(id: &str) -> Option<usize> {
    id.strip_prefix(LINE)?.parse().ok()
}

fn say(language: Language, en: &str, el: &str) -> String {
    match language {
        Language::En => en.to_string(),
        Language::El => el.to_string(),
    }
}

/// The menu at the top. Without "Edit" a page in a window of this system knows no copy and no paste.
pub fn top(app: &AppHandle, language: Language) -> tauri::Result<Menu<Wry>> {
    let name = brand::NAME;
    let word = |en: &str, el: &str| say(language, en, el);
    let quit = word(&format!("Quit {name}"), &format!("Τέλος του {name}"));
    let own = SubmenuBuilder::new(app, name)
        .item(&Known::hide(app, Some(&word("Hide", "Απόκρυψη")))?)
        .item(&Known::hide_others(
            app,
            Some(&word("Hide Others", "Απόκρυψη άλλων")),
        )?)
        .item(&Known::show_all(
            app,
            Some(&word("Show All", "Εμφάνιση όλων")),
        )?)
        .separator()
        .item(&MenuItem::with_id(app, QUIT, quit, true, Some("Cmd+Q"))?)
        .build()?;
    let edit = SubmenuBuilder::new(app, word("Edit", "Επεξεργασία"))
        .item(&Known::undo(app, Some(&word("Undo", "Αναίρεση")))?)
        .item(&Known::redo(app, Some(&word("Redo", "Επανάληψη")))?)
        .separator()
        .item(&Known::cut(app, Some(&word("Cut", "Αποκοπή")))?)
        .item(&Known::copy(app, Some(&word("Copy", "Αντιγραφή")))?)
        .item(&Known::paste(app, Some(&word("Paste", "Επικόλληση")))?)
        .item(&Known::select_all(
            app,
            Some(&word("Select All", "Επιλογή όλων")),
        )?)
        .build()?;
    let again = word("Sign In Again", "Σύνδεση ξανά");
    let view = SubmenuBuilder::new(app, word("View", "Προβολή"))
        .item(&MenuItem::with_id(
            app,
            SIGN_IN,
            again,
            true,
            Some("Cmd+R"),
        )?)
        .item(&Known::fullscreen(
            app,
            Some(&word("Full Screen", "Πλήρης οθόνη")),
        )?)
        .build()?;
    let window = SubmenuBuilder::new(app, word("Window", "Παράθυρο"))
        .item(&Known::minimize(
            app,
            Some(&word("Minimize", "Ελαχιστοποίηση")),
        )?)
        .item(&Known::close_window(app, Some(&word("Close", "Κλείσιμο")))?)
        .build()?;
    MenuBuilder::new(app)
        .items(&[&own, &edit, &view, &window])
        .build()
}

/// The menu in the menu bar. Its lines are changed in place, so that an open menu does not close under the hand of the person.
pub struct Tray {
    waiting: MenuItem<Wry>,
    switches: Vec<CheckMenuItem<Wry>>,
    stays: CheckMenuItem<Wry>,
    language: Language,
}

impl Tray {
    pub fn build(app: &AppHandle, language: Language, settings: &Settings) -> tauri::Result<Tray> {
        let word = |en: &str, el: &str| say(language, en, el);
        let mut found = lines(&State::UNKNOWN, settings.notifications, language).into_iter();
        let text = found.next().map(|line| line.text).unwrap_or_default();
        let waiting = MenuItem::with_id(app, "waiting", text, false, None::<&str>)?;
        let mut switches = Vec::new();
        for (number, line) in found.enumerate() {
            let id = format!("{LINE}{}", number + 1);
            switches.push(CheckMenuItem::with_id(
                app,
                id,
                line.text,
                true,
                line.is_on,
                None::<&str>,
            )?);
        }
        let stays = CheckMenuItem::with_id(
            app,
            STAYS,
            word(
                "Stays here when the window closes",
                "Μένει εδώ όταν κλείνει το παράθυρο",
            ),
            true,
            settings.stays_in_menu_bar,
            None::<&str>,
        )?;
        let mut menu = MenuBuilder::new(app)
            .text(OPEN, word("Open the window", "Άνοιγμα παραθύρου"))
            .item(&waiting)
            .separator();
        for item in &switches {
            menu = menu.item(item);
        }
        let menu = menu
            .separator()
            .text(
                FOLDER,
                word("Folder for new work…", "Φάκελος για νέα δουλειά…"),
            )
            .item(&stays)
            .separator()
            .text(QUIT, word("Quit", "Τέλος"))
            .build()?;
        TrayIconBuilder::with_id("main")
            .icon_templated(Image::from_bytes(include_bytes!("../icons/menu.png"))?)
            .tooltip(brand::NAME)
            .menu(&menu)
            .build(app)?;
        Ok(Tray {
            waiting,
            switches,
            stays,
            language,
        })
    }

    /// Says what is known now. A click has already turned the mark of a line, and this puts it back until the server says otherwise.
    pub fn say(&self, state: &State, settings: &Settings) -> tauri::Result<()> {
        let mut found = lines(state, settings.notifications, self.language).into_iter();
        if let Some(line) = found.next() {
            self.waiting.set_text(line.text)?;
        }
        for (item, Line { text, is_on, .. }) in self.switches.iter().zip(found) {
            item.set_text(text)?;
            item.set_checked(is_on)?;
        }
        self.stays.set_checked(settings.stays_in_menu_bar)
    }
}
