//! The table of methods against plan Appendix B (decision 0002, "Socket protocol"), read from the plan itself.
//!
//! Every method of Appendix B must be in the table once. A method that this build does not register must be in
//! `MISSING_UNTIL` with the chunk that brings it, and every entry of that list must still be missing. So a method
//! cannot be forgotten, and a method that is built is removed from the list.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_kernel::methods;
use harness_kernel::table::{METHODS, State, find, offered_namespaces};
use std::collections::BTreeSet;
use std::path::Path;

/// Methods of Appendix B that this build does not register, with the chunk that brings each one.
const MISSING_UNTIL: &[(&str, &str)] = &[
    ("kernel.away_mode_set", "M6.5"),
    ("kernel.away_mode_status", "M6.5"),
    ("trust.check_permission", "M1.2"),
    ("trust.check_ring0_path", "M1.2"),
    ("trust.run_sandboxed", "M1.2"),
    ("trust.kill_sandbox", "M1.2"),
    ("trust.secret_status", "M1.2"),
    ("trust.secret_set", "M1.2"),
    ("trust.secret_delete", "M1.2"),
    ("trust.approval_create", "M1.2"),
    ("trust.approval_resolve", "M1.2"),
    ("trust.device_pair", "M1.2"),
    ("trust.device_verify", "M1.2"),
    ("trust.device_revoke", "M1.2"),
    ("guards.acquire_lock", "M1.2"),
    ("guards.release_lock", "M1.2"),
    ("guards.check_budget", "M1.2"),
    ("guards.reserve", "M1.2"),
    ("guards.settle", "M1.2"),
    ("guards.killswitch_status", "M1.2"),
    ("guards.set_killswitch", "M1.2"),
    ("cron.trigger_now", "M6.1"),
    ("memory.approve_probation", "M3.1"),
    ("memory.reject_probation", "M3.1"),
    ("codeidx.build_graph", "M1.6"),
    ("codeidx.impact", "M1.6"),
    ("codeidx.search", "M1.6"),
    ("codeidx.propose_patch", "M1.6"),
    ("tokenizer.count", "M1.4"),
    ("tokenizer.discover_local", "M1.4"),
    ("tokenizer.calibrate_drift", "M1.4"),
    ("tokenizer.tokenize_search", "M1.4"),
    ("tokenizer.compress_tool_output", "M1.4"),
    ("tokenizer.list_profiles", "M1.4"),
    ("profiles.verify", "M2.1"),
    ("promotion.start_shadow", "M4.4"),
    ("promotion.start_canary", "M4.4"),
    ("promotion.evaluate", "M4.3"),
    ("promotion.promote", "M4.4"),
    ("promotion.roll_back", "M4.4"),
    ("promotion.drift_check", "M4.4"),
];

/// The names in the table of Appendix B, from the section "Kernel methods" up to "Sandbox" in docs/PLAN.md.
fn appendix_b_methods() -> BTreeSet<String> {
    let plan = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/PLAN.md");
    let text = std::fs::read_to_string(&plan).expect("the plan is readable");
    let start = text
        .find("### Kernel methods")
        .expect("Appendix B has its methods");
    let end = text[start..]
        .find("### Sandbox")
        .map_or(text.len(), |at| start + at);
    let section = &text[start..end];
    let name = regex_free_names(section);
    assert!(
        name.len() >= 100,
        "Appendix B names were read: {}",
        name.len()
    );
    name
}

/// Every backquoted `namespace.method` in a table row of the section.
fn regex_free_names(section: &str) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for line in section.lines().filter(|line| line.starts_with("| `")) {
        for piece in line.split('`').skip(1).step_by(2) {
            if is_method_name(piece) {
                names.insert(piece.to_owned());
            }
        }
    }
    names
}

fn is_method_name(text: &str) -> bool {
    let Some((namespace, method)) = text.split_once('.') else {
        return false;
    };
    let word = |part: &str| {
        let mut chars = part.chars();
        chars.next().is_some_and(|c| c.is_ascii_lowercase())
            && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    };
    word(namespace) && word(method)
}

#[test]
fn every_method_of_appendix_b_is_in_the_table_exactly_once() {
    let plan = appendix_b_methods();
    let mut seen = BTreeSet::new();
    for spec in METHODS {
        assert!(
            seen.insert(spec.name),
            "{} is in the table twice",
            spec.name
        );
    }
    let table: BTreeSet<String> = METHODS.iter().map(|spec| spec.name.to_owned()).collect();
    let forgotten: Vec<&String> = plan.difference(&table).collect();
    let invented: Vec<&String> = table.difference(&plan).collect();
    assert!(
        forgotten.is_empty(),
        "in Appendix B but not in the table: {forgotten:?}"
    );
    assert!(
        invented.is_empty(),
        "in the table but not in Appendix B: {invented:?}"
    );
}

#[test]
fn a_method_that_is_not_registered_is_listed_with_its_chunk_and_nothing_else_is() {
    let missing: Vec<(&str, &str)> = METHODS
        .iter()
        .filter_map(|spec| match spec.state {
            State::Missing(chunk) => Some((spec.name, chunk)),
            State::Registered => None,
        })
        .collect();
    println!(
        "{} of {} methods of Appendix B are not registered yet:",
        missing.len(),
        METHODS.len()
    );
    for (name, chunk) in &missing {
        println!("  {name} -> {chunk}");
    }
    let listed: BTreeSet<(&str, &str)> = MISSING_UNTIL.iter().copied().collect();
    let actual: BTreeSet<(&str, &str)> = missing.iter().copied().collect();
    let unlisted: Vec<_> = actual.difference(&listed).collect();
    let stale: Vec<_> = listed.difference(&actual).collect();
    assert!(
        unlisted.is_empty(),
        "missing but not listed in MISSING_UNTIL: {unlisted:?}"
    );
    assert!(
        stale.is_empty(),
        "listed in MISSING_UNTIL but registered or changed: {stale:?}"
    );
}

#[test]
fn every_registered_method_has_a_handler_and_every_missing_one_has_none() {
    for spec in METHODS {
        let handler = methods::handler(spec.name);
        match spec.state {
            State::Registered => assert!(
                handler.is_some(),
                "{} is registered without a handler",
                spec.name
            ),
            State::Missing(_) => assert!(
                handler.is_none(),
                "{} has a handler but is not registered",
                spec.name
            ),
        }
    }
}

#[test]
fn a_namespace_is_offered_only_when_one_of_its_methods_is_registered() {
    let offered = offered_namespaces();
    assert!(offered.contains(&"kernel"));
    for namespace in ["trust", "guards", "codeidx", "tokenizer", "promotion"] {
        assert!(
            !offered.contains(&namespace),
            "{namespace} must not be offered"
        );
    }
    assert!(find("kernel.ping").is_some());
}

/// Every method of the table names its answer. A registered method with an untyped answer says why, and every
/// contract type that the table names exists in the schemas.
#[test]
fn every_method_names_its_answer_and_every_named_type_exists() {
    use harness_kernel::table::{Answer, Part};
    let types = harness_protocol::schema::definitions().expect("the schemas load");
    let exists = |name: &str| types.contains_key(name);
    for spec in METHODS {
        match spec.answer {
            Answer::Unset => panic!("{} names no answer", spec.name),
            Answer::Untyped(reason) => assert!(
                !reason.trim().is_empty(),
                "{} has an untyped answer and no reason",
                spec.name
            ),
            Answer::Whole(name) => assert!(exists(name), "{}: no type {name}", spec.name),
            Answer::Parts(parts) => {
                assert!(!parts.is_empty(), "{} names no part", spec.name);
                for Part { path, contract, .. } in parts {
                    assert!(
                        exists(contract),
                        "{}: {path} has no type {contract}",
                        spec.name
                    );
                    assert!(!path.is_empty(), "{}: a part has a path", spec.name);
                }
            }
        }
        if let Some(name) = spec.params {
            assert!(exists(name), "{}: params have no type {name}", spec.name);
        }
    }
}

/// Only a write takes a command id, and the methods that take one are the ones that answer a repeated command with
/// the first answer.
#[test]
fn a_command_id_is_taken_only_by_a_write_and_the_three_commands_take_one() {
    let taking: Vec<&str> = METHODS
        .iter()
        .filter(|spec| spec.command_id)
        .map(|spec| spec.name)
        .collect();
    assert_eq!(taking, vec!["run.submit", "run.cancel", "run.resume"]);
    for spec in METHODS.iter().filter(|spec| spec.command_id) {
        assert!(spec.writes, "{} takes a command id and writes", spec.name);
    }
}

#[test]
fn no_method_that_is_missing_waits_for_this_chunk() {
    // Point 2 of round two: every method that the chunk of this part was to bring is registered, so no entry may
    // still name it as the chunk it waits for.
    for spec in METHODS {
        if let State::Missing(reason) = spec.state {
            assert!(
                !reason.contains("M1.1c"),
                "{} waits for M1.1c: {reason}",
                spec.name
            );
            assert!(!reason.is_empty(), "{} gives a reason", spec.name);
        }
    }
}
