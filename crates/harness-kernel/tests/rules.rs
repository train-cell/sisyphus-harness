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

/// The file that keeps each rule which no method carries.
const KEPT_IN: &[(&str, &str)] = &[
    (
        "compatibility-min-not-above-max",
        "packages/organ-sdk/src/plugin.ts",
    ),
    (
        "passed-only-when-every-check-passed",
        "crates/harness-kernel/src/kit.rs",
    ),
    (
        "ci-low-not-above-ci-high",
        "crates/harness-ledger/src/evolution/gate.rs",
    ),
    (
        "reuse-source-names-commit-or-version",
        "scripts/licenses.py",
    ),
];

/// Every rule is carried through the socket by a registered method, or it is listed with the chunk that has brought
/// its record, and here with the file that keeps it. The lists are read, and both must exist (round 2, point 6).
#[test]
fn every_rule_is_carried_by_a_registered_method_or_listed_with_its_chunk() {
    use harness_kernel::rules::{CARRIED, NOT_CARRIED};
    use harness_kernel::table::{self, State};
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let plan = std::fs::read_to_string(root.join("docs/PLAN.md")).expect("the plan is read");
    let mut seen = BTreeSet::new();
    for (rule, method) in CARRIED {
        let spec = table::find(method).unwrap_or_else(|| panic!("{method} is not in the table"));
        assert_eq!(
            spec.state,
            State::Registered,
            "{method} carries {rule} and is registered"
        );
        assert!(seen.insert(*rule), "{rule} is listed once");
    }
    let listed: Vec<&str> = NOT_CARRIED.iter().map(|(rule, ..)| *rule).collect();
    let kept: Vec<&str> = KEPT_IN.iter().map(|(rule, _)| *rule).collect();
    assert_eq!(
        kept, listed,
        "each rule that no method carries has its file"
    );
    for (rule, place) in KEPT_IN {
        assert!(root.join(place).is_file(), "{rule} names {place}");
    }
    for (rule, chunk, how) in NOT_CARRIED {
        assert!(!how.is_empty(), "{rule} says how it is kept");
        assert!(
            plan.contains(&format!("**{chunk} ")),
            "{rule} names chunk {chunk}, which the plan has"
        );
        assert!(seen.insert(*rule), "{rule} is listed once");
    }
    let every: BTreeSet<&str> = RULES.iter().map(|rule| rule.id).collect();
    assert_eq!(
        seen, every,
        "every rule of the module is carried or listed, and nothing else is"
    );
}
