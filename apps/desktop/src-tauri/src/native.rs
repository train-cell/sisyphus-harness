//! What only the system can do: a question in a window of its own, a folder that the person chooses, the language, a notification.
//! Everything here is called from the main thread but the notification, whose centre takes any thread.
use block2::RcBlock;
use desktop_core::language::{Language, language_of};
use desktop_core::notify::Notifier;
use harness_protocol::brand;
use objc2::MainThreadMarker;
use objc2::runtime::Bool;
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{NSBundle, NSError, NSLocale, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNUserNotificationCenter,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

pub fn language() -> Language {
    let preferred = NSLocale::preferredLanguages()
        .firstObject()
        .map(|one| one.to_string());
    language_of(|name| std::env::var(name).ok(), preferred.as_deref())
}

pub struct Words<'a> {
    pub title: &'a str,
    pub text: &'a str,
    pub yes: &'a str,
    /// Without it there is one button, and the answer is no question.
    pub no: Option<&'a str>,
}

/// Whether the person has said yes. The "no" is the button that Escape presses.
pub fn ask(words: &Words<'_>) -> bool {
    let Some(main) = MainThreadMarker::new() else {
        return false;
    };
    let alert = NSAlert::new(main);
    alert.setMessageText(&NSString::from_str(words.title));
    alert.setInformativeText(&NSString::from_str(words.text));
    alert.addButtonWithTitle(&NSString::from_str(words.yes));
    if let Some(no) = words.no {
        let button = alert.addButtonWithTitle(&NSString::from_str(no));
        button.setKeyEquivalent(&NSString::from_str("\u{1b}"));
    }
    alert.runModal() == NSAlertFirstButtonReturn
}

/// The folder that the person chooses, or nothing.
pub fn choose_folder(message: &str, button: &str) -> Option<PathBuf> {
    let main = MainThreadMarker::new()?;
    let panel = NSOpenPanel::openPanel(main);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setAllowsMultipleSelection(false);
    panel.setMessage(Some(&NSString::from_str(message)));
    panel.setPrompt(Some(&NSString::from_str(button)));
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    let path = panel.URLs().firstObject()?.path()?;
    Some(PathBuf::from(path.to_string()))
}

/// The notification centre of the system. It knows only programs that lie in an app folder, so a bare program has none.
pub struct SystemNotifier {
    count: AtomicU64,
}

impl SystemNotifier {
    pub fn new() -> Option<SystemNotifier> {
        NSBundle::mainBundle().bundleIdentifier()?;
        Some(SystemNotifier {
            count: AtomicU64::new(0),
        })
    }

    /// The system asks the person once, in its own words. A no stands until they change it in the settings of the system.
    pub fn ask_the_system(&self) {
        let options = UNAuthorizationOptions::Alert;
        let heard = RcBlock::new(|_is_allowed: Bool, _error: *mut NSError| {});
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(options, &heard);
    }
}

impl Notifier for SystemNotifier {
    fn tell(&mut self, text: &str) -> Result<(), String> {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(brand::NAME));
        content.setBody(&NSString::from_str(text));
        let number = self.count.fetch_add(1, Ordering::Relaxed);
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&format!("{}-{number}", std::process::id())),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
        Ok(())
    }
}
