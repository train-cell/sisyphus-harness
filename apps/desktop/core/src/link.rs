//! A link of the system that opens a conversation: `COMMAND://session/ID`. Any program and any web page can call one, so it can do one thing
//! only: show the page of that conversation. It starts nothing, answers nothing and types nothing, and there is no other kind of link.
use crate::address::Origin;
use crate::language::Language;
use harness_protocol::brand::COMMAND;

/// The rule of the kernel for the ID of a conversation.
const MOST: usize = 128;

/// The ID in a link, or nothing when the link is not exactly of this form. What stands in it is never guessed or repaired.
pub fn conversation(link: &str) -> Option<&str> {
    let id = link
        .strip_prefix(COMMAND)?
        .strip_prefix("://session/")
        .filter(|id| id.len() <= MOST)?;
    let begins = id.bytes().next()?.is_ascii_alphanumeric();
    let is_whole = id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte));
    (begins && is_whole).then_some(id)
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
