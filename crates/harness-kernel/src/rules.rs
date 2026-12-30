//! The cross-field rules of `schemas/README.md` ("Cross-field rules"). A schema checks one field at a time;
//! these checks run on the value after the schema has accepted it, before anything is stored. Each rule has
//! one entry in `RULES`, named by its ID. A test reads the README section and fails when the two differ.
//!
//! A rule's refusal names the path of the field, so the caller learns what to change (`ERR_CONTRACT_RULE`).

use serde_json::Value;

/// A rule that does not hold. `path` is the JSON pointer of the field that breaks it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    pub rule: &'static str,
    pub path: String,
    pub message: String,
}

/// One rule: its ID, the schema of the object it checks, and the check itself.
pub struct Rule {
    pub id: &'static str,
    pub schema: &'static str,
    pub check: fn(&Value) -> Result<(), (String, String)>,
}

/// Every cross-field rule of the README, in the order of the README.
pub const RULES: &[Rule] = &[
    Rule {
        id: "estimate-low-not-above-high",
        schema: "UsageEstimate",
        check: estimate_low_not_above_high,
    },
    Rule {
        id: "upper-bound-at-least-tokens",
        schema: "TokenCount",
        check: upper_bound_at_least_tokens,
    },
    Rule {
        id: "compatibility-min-not-above-max",
        schema: "Compatibility",
        check: compatibility_min_not_above_max,
    },
    Rule {
        id: "passed-only-when-every-check-passed",
        schema: "ConformanceReceipt",
        check: passed_only_when_every_check_passed,
    },
    Rule {
        id: "not-succeeded-has-state-reason",
        schema: "ResultReceipt",
        check: not_succeeded_has_state_reason,
    },
    Rule {
        id: "day-exists",
        schema: "BudgetEntry",
        check: day_exists,
    },
    Rule {
        id: "ci-low-not-above-ci-high",
        schema: "EvalReceipt",
        check: ci_low_not_above_ci_high,
    },
    Rule {
        id: "exact-count-needs-tokenizer-files",
        schema: "TokenizerProfile",
        check: exact_count_needs_tokenizer_files,
    },
    Rule {
        id: "reuse-source-names-commit-or-version",
        schema: "ReuseSource",
        check: reuse_source_names_commit_or_version,
    },
];

/// The rules that a registered method carries through the socket, with that method. A receipt of a run is
/// `ResultReceipt`: `run.cancel` writes it, and `run.receipt` reads it.
pub const CARRIED: &[(&str, &str)] = &[
    ("estimate-low-not-above-high", "route.record"),
    ("not-succeeded-has-state-reason", "run.cancel"),
    ("day-exists", "guards.reserve"),
    ("upper-bound-at-least-tokens", "tokenizer.count"),
    (
        "exact-count-needs-tokenizer-files",
        "tokenizer.discover_local",
    ),
];

/// The rules about a record that no method takes as it is: the rule, the plan chunk that has brought the record, the file that keeps the rule, and
/// how. A test reads this list (`tests/rules.rs`), so that a new rule cannot go unlisted.
pub const NOT_CARRIED: &[(&str, &str, &str, &str)] = &[
    (
        "compatibility-min-not-above-max",
        "M5.1",
        "packages/organ-sdk/src/plugin.ts",
        "the SDK takes a manifest only when the protocol of this harness lies between the two, so none is in the wrong order",
    ),
    (
        "passed-only-when-every-check-passed",
        "M5.1",
        "crates/harness-kernel/src/kit.rs",
        "the kernel starts the kit, counts its checks and writes `passed` itself; nobody can hand in a receipt",
    ),
    (
        "ci-low-not-above-ci-high",
        "M4.3",
        "crates/harness-ledger/src/evolution/gate.rs",
        "nothing makes an `EvalReceipt` or stores one: the gate of the kernel's own installation reads the runs, and its `GateDecision` stands in its place",
    ),
    (
        "reuse-source-names-commit-or-version",
        "M0.1",
        "scripts/licenses.py",
        "the check of the licences reads the sources of reuse/MANIFEST.toml; the kernel never gets one",
    ),
];

/// Runs every rule of a schema on a value that the schema has accepted. The first violation wins.
pub fn check(schema: &str, value: &Value) -> Result<(), Violation> {
    for rule in RULES.iter().filter(|rule| rule.schema == schema) {
        if let Err((path, message)) = (rule.check)(value) {
            return Err(Violation {
                rule: rule.id,
                path,
                message,
            });
        }
    }
    Ok(())
}

fn fail(path: &str, message: &str) -> Result<(), (String, String)> {
    Err((path.to_owned(), message.to_owned()))
}

fn number(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

/// `UsageEstimate`: each `<name>_low` is not above its `<name>_high`.
fn estimate_low_not_above_high(value: &Value) -> Result<(), (String, String)> {
    let Some(object) = value.as_object() else {
        return Ok(());
    };
    for (key, low) in object {
        let Some(stem) = key.strip_suffix("_low") else {
            continue;
        };
        let high_key = format!("{stem}_high");
        let (Some(low), Some(high)) = (low.as_f64(), number(value, &high_key)) else {
            continue;
        };
        if low > high {
            return fail(&format!("/{key}"), "the low value is above the high value");
        }
    }
    Ok(())
}

/// `TokenCount`: `upper_bound` is at least `tokens`.
fn upper_bound_at_least_tokens(value: &Value) -> Result<(), (String, String)> {
    match (number(value, "tokens"), number(value, "upper_bound")) {
        (Some(tokens), Some(bound)) if bound < tokens => {
            fail("/upper_bound", "the upper bound is below the token count")
        }
        _ => Ok(()),
    }
}

/// `Compatibility`: `protocol_min` is not above `protocol_max`, compared as (major, minor).
fn compatibility_min_not_above_max(value: &Value) -> Result<(), (String, String)> {
    let version = |key: &str| -> Option<(i64, i64)> {
        let part = value.get(key)?;
        Some((part.get("major")?.as_i64()?, part.get("minor")?.as_i64()?))
    };
    match (version("protocol_min"), version("protocol_max")) {
        (Some(min), Some(max)) if min > max => {
            fail("/protocol_min", "the minimum protocol is above the maximum")
        }
        _ => Ok(()),
    }
}

/// `ConformanceReceipt`: `passed` is true only when every check passed.
fn passed_only_when_every_check_passed(value: &Value) -> Result<(), (String, String)> {
    if value.get("passed") != Some(&Value::Bool(true)) {
        return Ok(());
    }
    match (
        value.get("checks_passed").and_then(Value::as_i64),
        value.get("checks_total").and_then(Value::as_i64),
    ) {
        (Some(passed), Some(total)) if passed == total => Ok(()),
        _ => fail("/passed", "passed is true but not every check passed"),
    }
}

/// `ResultReceipt`: a receipt that is not `succeeded` has a `state_reason`.
fn not_succeeded_has_state_reason(value: &Value) -> Result<(), (String, String)> {
    let terminal = value.get("terminal_state").and_then(Value::as_str);
    let reason = value
        .get("state_reason")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match terminal {
        Some("succeeded") | None => Ok(()),
        Some(_) if reason.is_empty() => fail(
            "/state_reason",
            "a receipt that did not succeed needs a state reason",
        ),
        Some(_) => Ok(()),
    }
}

/// `BudgetEntry`: `day_utc` is a day that exists (the schema checks only the shape `YYYY-MM-DD`).
fn day_exists(value: &Value) -> Result<(), (String, String)> {
    let Some(day) = value.get("day_utc").and_then(Value::as_str) else {
        return Ok(());
    };
    let format = time::macros::format_description!("[year]-[month]-[day]");
    match time::Date::parse(day, &format) {
        Ok(_) => Ok(()),
        Err(_) => fail("/day_utc", "the day does not exist"),
    }
}

/// `EvalReceipt`: `ci_low` is not above `ci_high`.
fn ci_low_not_above_ci_high(value: &Value) -> Result<(), (String, String)> {
    match (number(value, "ci_low"), number(value, "ci_high")) {
        (Some(low), Some(high)) if low > high => {
            fail("/ci_low", "the lower bound is above the upper bound")
        }
        _ => Ok(()),
    }
}

/// `TokenizerProfile`: `count_method` is `exact` only when the tokenizer file, its digest and the chat
/// template digest are all present.
fn exact_count_needs_tokenizer_files(value: &Value) -> Result<(), (String, String)> {
    if value.get("count_method").and_then(Value::as_str) != Some("exact") {
        return Ok(());
    }
    for key in ["tokenizer_file", "tokenizer_sha256", "chat_template_sha256"] {
        if value.get(key).is_none_or(Value::is_null) {
            return fail(
                "/count_method",
                "an exact count needs the tokenizer file and both digests",
            );
        }
    }
    Ok(())
}

/// `ReuseSource`: names a `commit` or a `version`.
fn reuse_source_names_commit_or_version(value: &Value) -> Result<(), (String, String)> {
    let named = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
    };
    if named("commit") || named("version") {
        Ok(())
    } else {
        fail("/commit", "a reuse source names a commit or a version")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn accepted(schema: &str, value: Value) {
        if let Err(violation) = check(schema, &value) {
            panic!("{schema} should be accepted, but: {violation:?}");
        }
    }

    fn refused(schema: &str, value: Value, rule: &str) {
        match check(schema, &value) {
            Err(violation) => assert_eq!(violation.rule, rule, "{violation:?}"),
            Ok(()) => panic!("{schema} should be refused by {rule}"),
        }
    }

    #[test]
    fn estimate_low_is_not_above_high() {
        accepted(
            "UsageEstimate",
            json!({"input_tokens_low": 10, "input_tokens_high": 10}),
        );
        refused(
            "UsageEstimate",
            json!({"input_tokens_low": 11, "input_tokens_high": 10}),
            "estimate-low-not-above-high",
        );
    }

    #[test]
    fn upper_bound_is_at_least_the_tokens() {
        accepted("TokenCount", json!({"tokens": 5, "upper_bound": 5}));
        refused(
            "TokenCount",
            json!({"tokens": 6, "upper_bound": 5}),
            "upper-bound-at-least-tokens",
        );
    }

    #[test]
    fn compatibility_minimum_is_not_above_maximum() {
        let version = |major, minor| json!({"major": major, "minor": minor});
        accepted(
            "Compatibility",
            json!({"protocol_min": version(1, 0), "protocol_max": version(1, 2)}),
        );
        refused(
            "Compatibility",
            json!({"protocol_min": version(2, 0), "protocol_max": version(1, 9)}),
            "compatibility-min-not-above-max",
        );
    }

    #[test]
    fn passed_needs_every_check_to_have_passed() {
        accepted(
            "ConformanceReceipt",
            json!({"passed": true, "checks_passed": 4, "checks_total": 4}),
        );
        accepted(
            "ConformanceReceipt",
            json!({"passed": false, "checks_passed": 3, "checks_total": 4}),
        );
        refused(
            "ConformanceReceipt",
            json!({"passed": true, "checks_passed": 3, "checks_total": 4}),
            "passed-only-when-every-check-passed",
        );
    }

    #[test]
    fn a_receipt_that_did_not_succeed_has_a_state_reason() {
        accepted("ResultReceipt", json!({"terminal_state": "succeeded"}));
        accepted(
            "ResultReceipt",
            json!({"terminal_state": "cancelled", "state_reason": "user_cancelled"}),
        );
        refused(
            "ResultReceipt",
            json!({"terminal_state": "failed"}),
            "not-succeeded-has-state-reason",
        );
    }

    #[test]
    fn a_day_must_exist() {
        accepted("BudgetEntry", json!({"day_utc": "2028-02-29"}));
        refused(
            "BudgetEntry",
            json!({"day_utc": "2026-02-29"}),
            "day-exists",
        );
        refused(
            "BudgetEntry",
            json!({"day_utc": "2026-13-01"}),
            "day-exists",
        );
    }

    #[test]
    fn ci_low_is_not_above_ci_high() {
        accepted("EvalReceipt", json!({"ci_low": -0.1, "ci_high": 0.2}));
        refused(
            "EvalReceipt",
            json!({"ci_low": 0.3, "ci_high": 0.2}),
            "ci-low-not-above-ci-high",
        );
    }

    #[test]
    fn an_exact_count_needs_the_tokenizer_files() {
        let full = json!({
            "count_method": "exact",
            "tokenizer_file": "tokenizer.json",
            "tokenizer_sha256": "a".repeat(64),
            "chat_template_sha256": "b".repeat(64),
        });
        accepted("TokenizerProfile", full);
        accepted("TokenizerProfile", json!({"count_method": "estimated"}));
        refused(
            "TokenizerProfile",
            json!({"count_method": "exact", "tokenizer_sha256": "a".repeat(64), "chat_template_sha256": "b".repeat(64)}),
            "exact-count-needs-tokenizer-files",
        );
    }

    #[test]
    fn a_reuse_source_names_a_commit_or_a_version() {
        accepted("ReuseSource", json!({"commit": "abc123"}));
        accepted("ReuseSource", json!({"version": "1.2.0"}));
        refused(
            "ReuseSource",
            json!({"repository": "https://example.invalid/x"}),
            "reuse-source-names-commit-or-version",
        );
    }

    #[test]
    fn every_rule_has_a_unique_id() {
        let mut ids: Vec<&str> = RULES.iter().map(|rule| rule.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), RULES.len());
    }
}
