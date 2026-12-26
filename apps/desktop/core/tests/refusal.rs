use desktop_core::child::ChildError;
use desktop_core::language::{Language, language_of};
use desktop_core::pages::{AGAIN, refusal, starting, title};
use desktop_core::refusal::{Reason, is_own_home, of_child, reason, words};
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::PermissionsExt;

const ALL: [Reason; 8] = [
    Reason::NoProgram,
    Reason::BadProgram,
    Reason::OtherVersion,
    Reason::NoEngine,
    Reason::HomeOfOthers,
    Reason::Unavailable,
    Reason::Ended,
    Reason::Unknown,
];

#[test]
fn a_different_protocol_version_is_named_as_such() {
    assert_eq!(
        reason(6, Some("ERR_PROTOCOL_VERSION")),
        Reason::OtherVersion
    );
}

#[test]
fn a_missing_engine_is_named_as_such() {
    for code in [
        "ERR_KERNEL_START",
        "ERR_KERNEL_BINARY",
        "ERR_KERNEL_NOT_RUNNING",
    ] {
        assert_eq!(reason(6, Some(code)), Reason::NoEngine, "{code}");
    }
}

#[test]
fn unavailable_without_a_known_code_is_unavailable() {
    assert_eq!(reason(6, None), Reason::Unavailable);
}

#[test]
fn an_unknown_code_is_unknown_and_its_words_show_no_code() {
    let state = reason(1, Some("ERR_NOPE"));
    assert_eq!(state, Reason::Unknown);
    for language in [Language::En, Language::El] {
        assert!(!words(state, language).contains("ERR_"));
    }
}

#[test]
fn every_reason_has_its_own_words_in_both_languages() {
    let texts: HashSet<String> = [Language::En, Language::El]
        .into_iter()
        .flat_map(|language| ALL.map(|reason| words(reason, language)))
        .collect();
    assert_eq!(texts.len(), 2 * ALL.len());
}

#[test]
fn an_engine_that_does_not_start_in_a_home_of_others_is_refused_because_of_the_home() {
    let root = tempfile::tempdir().expect("a folder");
    let error = ChildError::Refused {
        code: "ERR_KERNEL_START".to_string(),
        exit_code: 6,
    };
    for (mode, expected) in [
        (0o700, Reason::NoEngine),
        (0o755, Reason::NoEngine),
        (0o770, Reason::HomeOfOthers),
        (0o707, Reason::HomeOfOthers),
    ] {
        fs::set_permissions(root.path(), fs::Permissions::from_mode(mode)).expect("its mode");
        assert_eq!(of_child(&error, root.path()), expected, "{mode:o}");
    }
    assert!(is_own_home(&root.path().join("not-yet")));
    assert!(
        !is_own_home(std::path::Path::new("/usr")),
        "it belongs to the system"
    );
}

/// The page of the window loads nothing and runs nothing, and its one link is the one that the window knows.
#[test]
fn the_page_of_a_refusal_has_one_link_and_no_script() {
    for language in [Language::En, Language::El] {
        for reason in ALL {
            let page = refusal(reason, language);
            assert_eq!(page.matches("href=").count(), 1);
            assert!(page.contains(&format!("<a href=\"{AGAIN}\">")));
            for foreign in [
                "<script", "src=", "http:", "https:", "@import", "url(", "onclick",
            ] {
                assert!(!page.contains(foreign), "{foreign}");
            }
        }
    }
    assert!(refusal(Reason::Unknown, Language::El).contains("<html lang=\"el\">"));
    assert!(!starting(Language::El).contains("href="));
    assert_ne!(starting(Language::El), starting(Language::En));
}

/// A window that was open says that it is closed now, and not that it cannot open.
#[test]
fn the_page_of_an_ended_server_has_a_title_of_its_own() {
    for language in [Language::En, Language::El] {
        let title = title(Reason::Ended, language);
        assert_ne!(title, self::title(Reason::Unknown, language));
        assert!(refusal(Reason::Ended, language).contains(&format!("<title>{title} · ")));
    }
}

#[test]
fn the_language_is_the_first_word_that_says_one_and_then_that_of_the_system() {
    let with = |pairs: &'static [(&str, &str)], preferred: Option<&str>| {
        language_of(
            |name| {
                pairs
                    .iter()
                    .find(|(known, _)| *known == name)
                    .map(|(_, value)| (*value).to_string())
            },
            preferred,
        )
    };
    assert_eq!(with(&[("LANG", "el_GR.UTF-8")], None), Language::El);
    assert_eq!(
        with(&[("LC_ALL", "en_US"), ("LANG", "el_GR")], None),
        Language::En
    );
    assert_eq!(with(&[("LC_ALL", ""), ("LANG", "el")], None), Language::El);
    assert_eq!(with(&[("LANG", "elx_XX")], Some("el-GR")), Language::En);
    assert_eq!(with(&[], Some("el-GR")), Language::El);
    assert_eq!(with(&[("LANG", "C.UTF-8")], Some("el")), Language::El);
    assert_eq!(with(&[], None), Language::En);
}

#[test]
fn sixteen_near_miss_codes_are_not_mistaken_for_known_ones() {
    let near = [
        "err_protocol_version",
        "ERR_PROTOCOL_VERSION ",
        " ERR_PROTOCOL_VERSION",
        "ERR_PROTOCOL_VERSION_X",
        "ERR_KERNEL",
        "",
        "ERR_KERNEL_START\n",
        "ERR_KERNEL_START2",
        "ERR_KERNEL_NOT_RUNNING_",
        "err_kernel_start",
        "ERR_UNAUTHENTICATED",
        "ERR_CONNECT",
        "ERR_DEADLINE",
        "0",
        "ERR_\u{0}PROTOCOL_VERSION",
        "ERR_PROTOCOL_VERSİON",
    ];
    for code in near {
        let state = reason(1, Some(code));
        assert!(
            matches!(state, Reason::Unknown),
            "{code:?} was read as {state:?}"
        );
    }
}
