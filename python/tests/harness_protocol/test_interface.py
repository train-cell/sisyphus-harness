"""The four functions of the decision record, called as it writes them (ADR 0001, "Interfaces"),
and Python values that JSON cannot hold."""

from __future__ import annotations

import datetime
import math
import time
from decimal import Decimal

import pytest
from harness_protocol import canonical_json, decode, parse_strict, validate
from harness_protocol.artifact_generated import ArtifactFile
from harness_protocol.canonical import canonical_sha256
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.tokenizer_generated import SearchRules
from pydantic import ValidationError

DIGEST = "0" * 64
HALF = "α" + chr(0xD83D)


def notice(params: object) -> dict[str, object]:
    return {"jsonrpc": "2.0", "method": "run.event", "params": params}


def refusal(name: str, value: object) -> tuple[str, str] | None:
    error = validate(name, value)
    return None if error is None else (error.code.value, error.path)


def test_read_check_decode_and_write() -> None:
    value = parse_strict(
        f'{{"path":"σημειώσεις/a b.md","sha256":"{DIGEST}","bytes":12.0,"executable":false}}'
    )
    assert validate("ArtifactFile", value) is None
    file = decode(ArtifactFile, value)
    assert (file.path, file.bytes) == ("σημειώσεις/a b.md", 12)
    assert canonical_json(file.model_dump(mode="json")) == canonical_json(value)
    assert refusal("ArtifactFile", {}) == ("ERR_SCHEMA_REQUIRED", "")


def test_a_prompt_of_a_million_greek_letters_passes_the_usual_limit() -> None:
    assert parse_strict('"' + "ω" * 1_000_000 + '"') == "ω" * 1_000_000
    with pytest.raises(ContractError) as refused:
        parse_strict(" " * ((4 << 20) + 1))
    assert refused.value.code is ErrorCode.JSON_SIZE


@pytest.mark.parametrize(
    "value",
    [
        math.nan,
        -math.inf,
        10**400,
        (1, 2),
        {1, 2},
        b"bytes",
        Decimal("1.5"),
        datetime.datetime(2026, 1, 1, tzinfo=datetime.UTC),
        {1: "a key that is not text"},
    ],
    ids=lambda value: type(value).__name__,
)
def test_a_value_that_json_cannot_hold_is_refused(value: object) -> None:
    wrong = ErrorCode.SCHEMA_TYPE.value
    assert refusal("RpcNotification", notice({"x": [value]})) == (wrong, "/params/x/0")
    assert refusal("BudgetCaps", {"max_cost_usd": value}) == (wrong, "/max_cost_usd")
    assert refusal("RpcNotification", value) == (wrong, "")
    with pytest.raises(ContractError):
        canonical_json([value])


def test_half_a_surrogate_pair_is_refused_in_a_value_and_in_a_key() -> None:
    unicode = ErrorCode.JSON_UNICODE.value
    assert refusal("Scope", HALF) == (unicode, "")
    assert refusal("RpcNotification", notice({"x": [HALF]})) == (unicode, "/params/x/0")
    assert refusal("RpcNotification", notice({"x": {HALF: 1}})) == (unicode, "/params/x")
    for value in (HALF, {HALF: 1}):
        with pytest.raises(ContractError) as refused:
            canonical_sha256(value)
        assert refused.value.code is ErrorCode.JSON_UNICODE


def test_a_long_key_is_not_copied_for_every_item_below_it() -> None:
    """The slow form took 37 seconds for this value. The limit is wide for a busy machine."""
    value = notice({"k" * 8_000_000: [0] * 400_000})
    start = time.monotonic()
    assert validate("RpcNotification", value) is None
    assert time.monotonic() - start < 10


@pytest.mark.parametrize("look_alike", [1, 1.0, 0, "true", None])
def test_a_fixed_true_is_not_the_number_one(look_alike: object) -> None:
    """In Python 1 == True, so a plain Literal[True] accepts 1. The schema does not."""
    rules: dict[str, object] = {
        "algorithm_version": "1.0.0",
        "normalization": "nfd_casefold_sigma_nfc",
        "split_points": ["_"],
        "aliases": [],
        "keep_exact_terms": True,
    }
    assert SearchRules.model_validate(rules).keep_exact_terms is True
    wrong = {**rules, "keep_exact_terms": look_alike}
    assert validate("SearchRules", wrong) is not None
    with pytest.raises(ValidationError):
        SearchRules.model_validate(wrong)
