//! A link of the system. Anybody can write one, so everything that is not exactly the address of a conversation opens nothing.
use desktop_core::address::{Navigation, child_origin, navigation};
use desktop_core::language::Language;
use desktop_core::link::{address_of, conversation, damaged, words_to_go};
use harness_protocol::brand::COMMAND;

fn link(rest: &str) -> String {
    format!("{COMMAND}{rest}")
}

#[test]
fn a_link_to_a_conversation_names_its_id() {
    let long = "a".repeat(128);
    for id in ["session-0a1b2c", "S", "7", "a.b_c:d-e", &long] {
        assert_eq!(
            conversation(&link(&format!("://session/{id}"))),
            Some(id),
            "{id}"
        );
    }
}

#[test]
fn every_other_link_opens_nothing() {
    let too_long = format!("://session/{}", "a".repeat(129));
    let hostile = [
        "",
        ":",
        "://",
        "://session",
        "://session/",
        "://session/a/",
        "://session/a/b",
        "://session/../runs/x",
        "://session/..",
        "://session/.a",
        "://session/a?answer=yes",
        "://session/a#code=ABCD-2345",
        "://session/a%2Fb",
        "://session/%61",
        "://session/a b",
        "://session/a\n",
        "://session/συνομιλία",
        "://session//a",
        "://Session/a",
        "://session:80/a",
        "://x@session/a",
        "://run/a",
        "://approve/a",
        "://session/a\0",
        ":session/a",
        " ://session/a",
        &too_long,
    ];
    for rest in hostile {
        assert_eq!(conversation(&link(rest)), None, "accepted {rest:?}");
    }
    for other in ["https://session/a", "shell://session/a", "session/a", "a"] {
        assert_eq!(conversation(other), None, "accepted {other:?}");
    }
}

/// Whatever ID a link has, the window stays at its own child: the ID is one part of a path and nothing else.
#[test]
fn a_link_never_leads_away_from_the_page_of_this_computer() {
    let origin = child_origin("http://127.0.0.1:8123/").expect("the loopback address of the child");
    for id in ["session-0a1b2c", "a.b_c:d-e", "a..b", "a:80"] {
        let address = address_of(&origin, id);
        assert_eq!(address, format!("http://127.0.0.1:8123/s/{id}"));
        assert_eq!(navigation(&origin, &address), Navigation::Stay);
    }
}

/// The page that is there goes to the conversation without being loaded again (`apps/web/e2e/link.spec.ts` has the same words in a real page).
#[test]
fn the_page_that_is_there_is_told_a_place_and_nothing_else() {
    let words = words_to_go("a.b_c:d-e").expect("an ID");
    assert!(
        words.starts_with(r#"history.pushState(null, "", "/s/a.b_c:d-e");"#),
        "{words}"
    );
    assert!(!words.contains("PATH"), "{words}");
    assert!(!words.contains("location"), "{words}");
    for hostile in [
        "",
        ".a",
        "a\"",
        "a\\",
        "a\n",
        "a/b",
        "a\");alert(1);(\"",
        "ά",
        &"a".repeat(129),
    ] {
        assert_eq!(words_to_go(hostile), None, "{hostile:?}");
    }
}

#[test]
fn a_damaged_link_says_so_in_both_languages() {
    assert!(damaged(Language::En).contains("opens nothing"));
    assert!(damaged(Language::El).contains("δεν ανοίγει τίποτα"));
}
