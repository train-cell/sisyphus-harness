//! The names of jobs. The ledger alone decides which text is a name and when two names are the same (plan §13).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::cron::{self, JobRecord, MissedRunPolicy, NewJob, OriginKind};
use harness_ledger::{Ledger, LedgerError, Result};
use serde_json::json;
use unicode_normalization::UnicodeNormalization;

fn register(ledger: &Ledger, name: &str) -> Result<JobRecord> {
    let job = NewJob {
        job_id: None,
        name: name.into(),
        trigger: json!({"kind": "event", "event": "project_opened"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of("job"),
        delivery_channel: None,
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: None,
    };
    cron::register(ledger, &job)
}

/// A name goes to a terminal, a log and a phone. A control character there moves the cursor, ends the line or turns the text around.
#[test]
fn a_name_with_a_control_character_or_one_that_nobody_sees_is_refused() {
    let (_home, ledger) = fresh();
    for name in [
        "νυχτερινή\0",
        "\u{1b}[2Jκαθαρή",
        "δύο\nγραμμές",
        "δύο\r\nγραμμές",
        "τέλος\n",
        "\tαρχή",
        "a\u{7f}b",
        "a\u{85}b",
        "a\u{2028}b",
        "a\u{2029}b",
        "a\u{202e}b",
        "a\u{2066}b\u{2069}",
        // Nobody sees these, so two names would look the same. A copy from a web page brings them along.
        "χάπια\u{200b}",
        "\u{200b}",
        "ανα\u{ad}φορά",
        "\u{feff}mark",
        "a\u{200e}b",
        "a\u{2060}b",
        "a\u{e0041}b",
    ] {
        match register(&ledger, name).unwrap_err() {
            LedgerError::ContractRule { path, .. } => assert_eq!(path, "/name", "{name:?}"),
            other => panic!("{name:?}: {other}"),
        }
    }
    let empty = |name: &str| register(&ledger, name).unwrap_err().code();
    assert_eq!(
        (empty(""), empty("  \u{a0} ")),
        ("ERR_SCHEMA_LENGTH", "ERR_SCHEMA_LENGTH")
    );
}

/// The accent of a letter can be a part of it or a character of its own. A person sees one name, so it is one name.
#[test]
fn two_ways_to_write_the_same_letters_are_one_name() {
    let (_home, ledger) = fresh();
    let composed = "Πρωινός έλεγχος";
    let apart: String = composed.nfd().collect();
    assert_ne!(apart, composed);
    assert_eq!(register(&ledger, &apart).unwrap().name, composed);
    for twin in [composed, &apart, " Πρωινός έλεγχος "] {
        assert_eq!(
            register(&ledger, twin).unwrap_err().code(),
            "ERR_COMMAND_CONFLICT",
            "{twin:?}"
        );
    }
    // The limit counts what is kept: 64 letters, and the accents apart make 128 characters of them.
    let longest = "ά".repeat(64);
    let kept = register(&ledger, &longest.nfd().collect::<String>()).unwrap();
    assert_eq!(kept.name, longest);
    assert_eq!(
        register(&ledger, &"ά".repeat(65)).unwrap_err().code(),
        "ERR_SCHEMA_LENGTH"
    );
    // Characters that join others change what a person sees.
    for joined in [
        "οικογένεια 👨\u{200d}👩\u{200d}👧 family",
        "می\u{200c}خواهم",
    ] {
        assert_eq!(register(&ledger, joined).unwrap().name, joined);
    }
}
