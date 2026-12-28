//! A link of the system that opens a conversation: `COMMAND://session/ID`. Any program and any web page can call one, so it can do one thing
//! only: show the page of that conversation. It starts nothing, answers nothing and types nothing, and there is no other kind of link.
use crate::address::Origin;
use crate::language::Language;
use harness_protocol::brand::COMMAND;

/// The rule of the kernel for the ID of a conversation.
const MOST: usize = 128;

/// What the page of the child is told when it is in the window already. The page goes there by itself, as it does with a link of its own.
/// Loaded anew it would forget what somebody has typed in it and not sent, and any page of the web can call a link.
const GO: &str = include_str!("go.js");

fn is_id(id: &str) -> bool {
    id.len() <= MOST
        && id.starts_with(|first: char| first.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}

/// The ID in a link, or nothing when the link is not exactly of this form. What stands in it is never guessed or repaired.
pub fn conversation(link: &str) -> Option<&str> {
    link.strip_prefix(COMMAND)?
        .strip_prefix("://session/")
        .filter(|id| is_id(id))
}

/// The words for the page that is there, or nothing for what is no ID: such a one could end the text in which it stands.
pub fn words_to_go(id: &str) -> Option<String> {
    is_id(id).then(|| GO.replace("PATH", &path_of(id)))
}

/// The place of a conversation in the page. The page looks for it, and says so when there is none.
pub fn path_of(id: &str) -> String {
    format!("/s/{id}")
}

/// The whole address of it at the child, for whoever shows it without a code.
pub fn address_of(origin: &Origin, id: &str) -> String {
    format!("{}{}", origin.url().trim_end_matches('/'), path_of(id))
}

/// Why nothing has opened. The words of the link are not repeated: they came from anybody.
pub fn damaged(language: Language) -> &'static str {
    match language {
        Language::En => {
            "This link opens nothing. It may have been cut, or it is of another kind. A link to a conversation ends with its ID."
        }
        Language::El => {
            "Αυτός ο σύνδεσμος δεν ανοίγει τίποτα. Ίσως κόπηκε, ή είναι άλλου είδους. Ένας σύνδεσμος για συνομιλία τελειώνει με το ID της."
        }
    }
}
