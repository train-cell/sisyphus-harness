"""Structure rules: small validators, one error table, and the dialect's keyword table."""

from __future__ import annotations

import re
from pathlib import Path

from harness_protocol.errors import ErrorCode

REPO = Path(__file__).resolve().parents[3]
DECISION = REPO / "docs" / "decisions" / "0001-contract-dialect.md"
VALIDATORS = [
    REPO / "python" / "harness_protocol" / "validate.py",
    REPO / "packages" / "protocol" / "src" / "validate.ts",
    REPO / "crates" / "harness-protocol" / "src" / "validate.rs",
]


def test_each_validator_is_under_400_lines() -> None:
    for path in VALIDATORS:
        lines = path.read_text(encoding="utf-8").count("\n")
        assert lines < 400, f"{path.name} has {lines} lines"


def test_error_codes_are_the_decision_record_plus_protocol_version() -> None:
    documented = set(re.findall(r"ERR_[A-Z_]+", DECISION.read_text(encoding="utf-8")))
    codes = {code.value for code in ErrorCode}
    assert codes - documented == {"ERR_PROTOCOL_VERSION"}
    assert documented - codes == set()
