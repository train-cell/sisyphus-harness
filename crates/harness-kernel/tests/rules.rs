//! The cross-field rules of `schemas/README.md` against the module `src/rules.rs`. The test reads the README
//! section and fails when a rule that the README names has no entry in the module, or the module has an
//! entry that the README does not name.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_kernel::rules::RULES;
use std::collections::BTreeSet;
use std::path::Path;

/// Each rule of the README section, as the sentence of the README states it, with its entry in the module.
const README_RULES: &[(&str, &str)] = &[
    (
        "an estimate's `low` is not above `high`",
        "estimate-low-not-above-high",
    ),
    (
        "`upper_bound` is at least `tokens`",
        "upper-bound-at-least-tokens",
    ),
    (
        "a compatibility `min` is not above `max`",
        "compatibility-min-not-above-max",
    ),
    (
        "a receipt says `passed` only when every check passed",
        "passed-only-when-every-check-passed",
    ),
    (
        "a receipt that is not `succeeded` has a `state_reason`",
        "not-succeeded-has-state-reason",
    ),
    ("a day exists", "day-exists"),
    (
        "`ci_low` is not above `ci_high`",
        "ci-low-not-above-ci-high",
    ),
    (
        "a tokenizer profile says `exact` only when",
        "exact-count-needs-tokenizer-files",
    ),
    (
        "a reuse source names a `commit` or a `version`",
        "reuse-source-names-commit-or-version",
    ),
];

/// The section with every run of whitespace as one space, because the README wraps its lines.
fn cross_field_section() -> String {
    let readme = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas/README.md");
    let text = std::fs::read_to_string(&readme).expect("the schemas README is readable");
    let start = text
        .find("**Cross-field rules**")
        .expect("the README has the section");
    let rest = &text[start..];
    let end = rest.find("\n- **").unwrap_or(rest.len());
    rest[..end].split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn every_cross_field_rule_of_the_readme_has_an_entry_in_the_module() {
    let section = cross_field_section();
    let mut missing_from_module = Vec::new();
    for (sentence, id) in README_RULES {
        assert!(
            section.contains(sentence),
            "the README no longer states: {sentence}"
        );
        if !RULES.iter().any(|rule| rule.id == *id) {
            missing_from_module.push(*id);
        }
    }
    assert!(
        missing_from_module.is_empty(),
        "rules without an entry: {missing_from_module:?}"
    );
}

#[test]
fn the_module_has_no_rule_that_the_readme_does_not_name() {
    let named: BTreeSet<&str> = README_RULES.iter().map(|(_, id)| *id).collect();
    let module: BTreeSet<&str> = RULES.iter().map(|rule| rule.id).collect();
    assert_eq!(
        module, named,
        "the module and the README name the same rules"
    );
    assert_eq!(RULES.len(), README_RULES.len());
}

/// Every rule is carried through the socket by a registered method, or it is listed with the chunk that brings
/// the method that carries it. The list is read here, and the chunk must exist in the plan (round 2, point 6).
#[test]
fn every_rule_is_carried_by_a_registered_method_or_listed_with_its_chunk() {
    use harness_kernel::rules::{CARRIED, NOT_CARRIED};
    use harness_kernel::table::{self, State};
    let plan = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/PLAN.md"))
        .expect("the plan is read");
    let mut seen = BTreeSet::new();
    for (rule, method) in CARRIED {
        let spec = table::find(method).unwrap_or_else(|| panic!("{method} is not in the table"));
        assert_eq!(spec.state, State::Registered, "{method} carries {rule} and is registered");
        assert!(seen.insert(*rule), "{rule} is listed once");
    }
    for (rule, chunk, reason) in NOT_CARRIED {
        assert!(!reason.is_empty(), "{rule} says why no method carries it");
        assert!(plan.contains(&format!("**{chunk} ")), "{rule} names chunk {chunk}, which the plan has");
        assert!(seen.insert(*rule), "{rule} is listed once");
    }
    let every: BTreeSet<&str> = RULES.iter().map(|rule| rule.id).collect();
    assert_eq!(seen, every, "every rule of the module is carried or listed, and nothing else is");
}

/// A cancelled run's receipt passes the rule that a receipt which did not succeed has a state reason, as it is
/// read through the socket (`run.receipt`).
#[test]
fn a_cancelled_runs_receipt_read_through_the_socket_passes_its_rule() {
    use harness_kernel::rules::check;
    let receipt = serde_json::json!({
        "run_id": "run-r", "terminal_state": "cancelled", "state_reason": "user_cancelled",
        "checks": [], "evidence": [], "base_revision": null, "approvals": [],
        "outstanding_effects": [], "started_utc": "2026-12-23T10:00:00.000Z",
        "finished_utc": "2026-12-23T10:01:00.000Z",
        "usage": {"input_uncached_tokens": null, "input_cached_tokens": null, "output_tokens": null, "cost_usd": null},
        "corrections": [], "rollback_available": false
    });
    assert!(check("ResultReceipt", &receipt).is_ok());
}
