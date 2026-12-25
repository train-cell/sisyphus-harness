use desktop_core::refusal::{Reason, reason, words};
use std::collections::HashSet;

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
    assert!(!words(state).contains("ERR_"), "the words show the code");
}

#[test]
fn every_reason_has_its_own_words() {
    let all = [
        Reason::OtherVersion,
        Reason::NoEngine,
        Reason::Unavailable,
        Reason::Unknown,
    ];
    let texts: HashSet<&str> = all.iter().map(|reason| words(*reason)).collect();
    assert_eq!(texts.len(), all.len());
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
