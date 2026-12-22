"""The shared text cases: what the reader and the canonical writer do with one JSON text.

`schemas/text-cases.json` names the canonical text or the error code of each case. The Rust and
TypeScript tests read the same file, so the three languages agree with it and not only with each
other.
"""

from __future__ import annotations

import json
from pathlib import Path

from harness_protocol import canonical_json, parse_strict
from harness_protocol.errors import ContractError

CASES = Path(__file__).resolve().parents[3] / "schemas" / "text-cases.json"


def outcome(text: str) -> str:
    try:
        return canonical_json(parse_strict(text))
    except ContractError as error:
        return error.code.value


def test_every_text_case_has_its_canonical_text_or_code() -> None:
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    assert len(cases) >= 50
    failures = [
        f"{case['why']}: {case['text'][:60]!r} gave {got[:60]!r}"
        for case in cases
        if (got := outcome(case["text"])) != case.get("canonical", case.get("code"))
    ]
    assert not failures, "\n".join(failures)
