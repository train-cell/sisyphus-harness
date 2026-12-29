//! The table of methods against plan Appendix B (decision 0002, "Socket protocol"), read from the plan itself.
//!
//! Every method of Appendix B must be in the table once. A method that this build does not register must be in
//! `MISSING_UNTIL` with the chunk that brings it, and every entry of that list must still be missing. So a method
//! cannot be forgotten, and a method that is built is removed from the list.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_kernel::methods;
use harness_kernel::table::{
    Answer, METHODS, Params, Repeat, SHAPES, State, find, offered_namespaces,
};
use std::collections::BTreeSet;
use std::path::Path;

/// Methods of Appendix B that this build does not register, with the chunk that brings each one.
const MISSING_UNTIL: &[(&str, &str)] = &[];

/// Methods that Appendix B does not have, with the chunk that added each one. Decision 0002 says what they do and why the
/// plan's own methods do not suffice. A method in neither list is an invention, and the test below refuses it.
const ADDED: &[(&str, &str)] = &[
    ("ability.begin_exam", "M4.2"),
    ("ability.brake", "M4.4"),
    ("ability.end_exam", "M4.2"),
    ("ability.exam_plan", "M4.2"),
    ("ability.hardware", "M1.9"),
    ("ability.judge", "M4.2"),
    ("ability.level", "M2.1"),
    ("ability.lower", "M2.1"),
    ("ability.next_exercise", "M4.2"),
    ("ability.record_hardware", "M1.9"),
    ("ability.release_brake", "M4.4"),
    ("codeidx.changes", "M1.6"),
    ("codeidx.open_server", "M1.6"),
    ("codeidx.read", "M1.6"),
    ("codeidx.talk_server", "M1.6"),
    ("ledger.outbox_pending", "M1.8"),
    ("trust.device_list", "M6.2"),
    ("trust.place_add", "M8.2"),
    ("trust.place_list", "M8.2"),
    ("trust.place_remove", "M8.2"),
    ("trust.run_place", "M8.2"),
    ("trust.webhook_verify", "M6.2"),
    ("trust.redact", "M6.2"),
    ("trust.redact_many", "M7.1"),
    ("trust.run_part", "M5.1"),
    ("trace.export_preview", "M7.3"),
    ("provider.has_begun", "M7.3"),
    ("provider.now", "M7.3"),
    ("trace.export_run", "M7.3"),
    ("ledger.list_traces", "M7.1"),
    ("ledger.session_entries", "M1.8"),
    ("ledger.session_turns", "M7.1"),
    ("memory.graph", "M7.1"),
    ("ledger.get_entry", "M3.2"),
    ("ledger.keep_findings", "M4.1"),
    ("ledger.observe", "M4.1"),
    ("ledger.record_organ", "M3.4"),
    ("ledger.organ_accounts", "M3.4"),
    ("ledger.pin_organ", "M3.4"),
    ("ledger.organ_usage", "M3.4"),
    ("arena.finish_run", "M4.3"),
    ("arena.get_run", "M7.1"),
    ("arena.list_runs", "M7.1"),
    ("arena.look", "M4.3"),
    ("promotion.check_part", "M5.1"),
    ("promotion.accounts", "M4.7"),
    ("promotion.approve", "M4.4"),
    ("promotion.ask_owner", "M6.4"),
    ("promotion.ask_critic", "M4.3"),
    ("promotion.candidates", "M4.2"),
    ("promotion.decision", "M4.3"),
    ("promotion.go_on", "M4.7"),
    ("promotion.note_shadow", "M4.4"),
    ("promotion.propose", "M4.2"),
    ("promotion.reject", "M4.2"),
    ("promotion.rollout", "M4.4"),
    ("promotion.settle_drift", "M4.4"),
    ("promotion.versions", "M4.4"),
    ("provider.open_request", "M2.1"),
    ("provider.read_answer", "M2.1"),
    ("guards.owner_budget", "M2.2"),
    ("guards.set_autopromote", "M4.4"),
    ("route.list", "M2.2"),
    ("route.outcomes", "M2.2"),
    ("route.record", "M2.2"),
    ("store.disable_organ", "M7.1"),
    ("store.enable_organ", "M7.1"),
    ("store.keep_good", "M4.4"),
    ("store.last_good", "M4.4"),
    ("store.restore_good", "M4.4"),
    ("run.append_event", "M1.3"),
    ("run.list", "M1.9"),
    ("trust.approval_list", "M1.9"),
    ("trust.review_allow", "M2.4"),
    ("trust.approval_use", "M1.2"),
    ("trust.secret_command", "M2.1"),
    ("mcp.sign_in", "M8.2"),
    ("mcp.sign_out", "M8.2"),
    ("mcp.sign_ins", "M8.2"),
    ("mcp.open_request", "M8.2"),
    ("mcp.open_program", "M8.2"),
    ("mcp.read_answer", "M8.2"),
    ("run.close", "M1.3"),
    ("run.dispatch_effect", "M1.3"),
    ("run.finish", "M1.3"),
    ("run.settle_effect", "M1.3"),
    ("run.take_over", "M1.3"),
    ("run.renew_token", "M1.8"),
    ("jobs.list", "M1.8"),
    ("jobs.read", "M1.8"),
    ("jobs.start", "M1.8"),
    ("jobs.stop", "M1.8"),
    ("cron.propose", "M6.5"),
    ("guards.lock_holder", "M6.5"),
    ("tokenizer.weigh_request", "M5.6"),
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
    let added: BTreeSet<String> = ADDED.iter().map(|(name, _)| (*name).to_owned()).collect();
    let decision =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/decisions/0002-kernel.md");
    let decision = std::fs::read_to_string(&decision).expect("the decision is readable");
    for (name, chunk) in ADDED {
        assert!(!plan.contains(*name), "{name} is in Appendix B by now");
        assert!(table.contains(*name), "{name} is not in the table");
        assert!(
            decision.contains(&format!("`{name}`")) && decision.contains(chunk),
            "decision 0002 does not describe {name} of {chunk}"
        );
    }
    let known: BTreeSet<String> = plan.union(&added).cloned().collect();
    let invented: Vec<&String> = table.difference(&known).collect();
    assert!(
        forgotten.is_empty(),
        "in Appendix B but not in the table: {forgotten:?}"
    );
    assert!(
        invented.is_empty(),
        "in the table but neither in Appendix B nor in ADDED: {invented:?}"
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
    assert!(!offered.contains(&"nobody"));
    let is_built = |name: &str| {
        let own = METHODS
            .iter()
            .filter(|spec| spec.name.split('.').next() == Some(name));
        own.clone().any(|spec| spec.state == State::Registered)
    };
    assert!(offered.iter().all(|name| is_built(name)), "{offered:?}");
    assert!(find("kernel.ping").is_some());
}

/// Every method of the table names its answer. A registered method with an untyped answer says why, and every
/// contract type that the table names exists in the schemas.
#[test]
fn every_method_names_its_types_and_every_named_type_exists() {
    let types = harness_protocol::schema::definitions().expect("the schemas load");
    for spec in METHODS
        .iter()
        .filter(|spec| spec.state == State::Registered)
    {
        assert!(
            !matches!(spec.answer, Answer::Unset),
            "{} names no answer",
            spec.name
        );
        assert!(
            !matches!(spec.params, Params::Unset),
            "{} names no params",
            spec.name
        );
        if let Answer::Shape(name) = spec.answer {
            assert!(known_type(name, types), "{}: no type {name}", spec.name);
        }
        if let Params::Shape(name) = spec.params {
            assert!(
                known_type(name, types),
                "{}: params have no type {name}",
                spec.name
            );
        }
    }
    let mut names = std::collections::BTreeSet::new();
    for shape in SHAPES {
        assert!(
            names.insert(shape.name),
            "{} is described twice",
            shape.name
        );
        for (member, ty) in shape.fields {
            assert!(
                known_type(ty, types),
                "{}.{member}: no type {ty}",
                shape.name
            );
        }
    }
}

/// A type as the method table writes it: a contract type, a shape, a primitive, or one of the forms `[T]`, `T|null`
/// and `?T` around one of those.
fn known_type(name: &str, types: &std::collections::BTreeMap<String, serde_json::Value>) -> bool {
    if let Some(inner) = name
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
    {
        return known_type(inner, types);
    }
    if let Some(inner) = name
        .strip_suffix("|null")
        .or_else(|| name.strip_prefix('?'))
    {
        return known_type(inner, types);
    }
    matches!(
        name,
        "boolean" | "integer" | "number" | "string" | "any" | "object"
    ) || types.contains_key(name)
        || SHAPES.iter().any(|shape| shape.name == name)
}

#[test]
fn a_repeat_rule_is_given_by_every_write_and_by_no_read() {
    // A write says what a repeat does; a read is a plain read. Every write takes a command ID, except the one
    // whose key is its content (`store.put_blob`), the one that ends the kernel, the four that carry a secret, because the log of
    // commands keeps a digest of each request and the whole answer, the one that takes a place away, the two that talk with a program which remembers what was said,
    // the two that talk with a provider, which would bill the same question again, the two that talk with a server of tools, which can do
    // the same thing twice, and the three of a measurement, which lives in the
    // memory of its connection.
    let not_safe: Vec<&str> = METHODS
        .iter()
        .filter(|spec| matches!(spec.repeat, Repeat::NotSafe(_)))
        .map(|spec| spec.name)
        .collect();
    assert_eq!(
        not_safe,
        vec![
            "kernel.shutdown",
            "ability.begin_exam",
            "ability.judge",
            "ability.end_exam",
            "trust.place_add",
            "trust.place_remove",
            "trust.secret_set",
            "trust.device_pair",
            "codeidx.open_server",
            "codeidx.talk_server",
            "provider.open_request",
            "provider.read_answer",
            "mcp.sign_in",
            "mcp.open_request",
            "mcp.open_program",
            "mcp.read_answer"
        ],
        "nothing else is not_safe"
    );
    let same_key: Vec<&str> = METHODS
        .iter()
        .filter(|spec| matches!(spec.repeat, Repeat::SameKey(_)))
        .map(|spec| spec.name)
        .collect();
    assert_eq!(
        same_key,
        vec!["store.put_blob"],
        "only put_blob is keyed by content"
    );
    for name in [
        "run.submit",
        "flags.set",
        "cron.register",
        "profiles.stage",
        "ledger.session_update",
    ] {
        let spec = METHODS
            .iter()
            .find(|spec| spec.name == name)
            .expect("the method is in the table");
        assert_eq!(spec.repeat, Repeat::CommandId, "{name} takes a command ID");
    }
    for spec in METHODS
        .iter()
        .filter(|spec| spec.state == State::Registered)
    {
        if spec.writes {
            assert_ne!(
                spec.repeat,
                Repeat::Read,
                "{} writes and names no repeat rule",
                spec.name
            );
        } else {
            assert_eq!(
                spec.repeat,
                Repeat::Read,
                "{} reads and names a repeat rule",
                spec.name
            );
        }
        match spec.repeat {
            Repeat::SameKey(key) => assert!(!key.is_empty(), "{} names no key", spec.name),
            Repeat::NotSafe(reason) => {
                assert!(!reason.trim().is_empty(), "{} has no reason", spec.name)
            }
            _ => {}
        }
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
