//! What a script sees when something is refused (H12).
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::Code;
use harness_trust::rules::RuleSet;

#[test]
fn a_refusal_has_the_exit_code_of_the_plan() {
    let expected = [
        (
            2,
            vec![
                Code::InvalidInput,
                Code::PathInvalid,
                Code::NotFound,
                Code::RulesInvalid,
                Code::CommandConflict,
            ],
        ),
        (
            3,
            vec![
                Code::ApprovalRequired,
                Code::ApprovalExpired,
                Code::ApprovalDrift,
                Code::StaleBase,
            ],
        ),
        (
            4,
            vec![
                Code::Denied,
                Code::PathOutside,
                Code::PathProtected,
                Code::Ring0,
                Code::ApprovalTampered,
                Code::TooManyTries,
            ],
        ),
        (
            6,
            vec![
                Code::SandboxUnavailable,
                Code::SecretStore,
                Code::SecretMissing,
                Code::VaultLocked,
            ],
        ),
        (7, vec![Code::SandboxTeardown]),
        (1, vec![Code::Internal]),
    ];
    for (exit, codes) in expected {
        for code in codes {
            assert_eq!(code.exit_code(), exit, "{}", code.as_str());
        }
    }
    // The number comes with a real refusal too.
    let error = RuleSet::parse("not a rule file").unwrap_err();
    assert_eq!(error.code().exit_code(), 2);
}
