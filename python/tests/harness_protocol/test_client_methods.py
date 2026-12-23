"""The Python method table against the kernel's own table, and the unknown-key rule per method.

`harness-kernel --methods` prints one JSON object: `methods` (one row per registered method:
principals, writes, command_id, repeat, params, result), `notifications`, and the envelopes and
untyped answers. The Python table must name the same methods, in both directions, with the same
principals, write flags, command_id flags and repeat behaviour, and each row must carry its
parameter and answer types. The repeat and type comparisons stay red until the kernel prints what
they compare."""

from __future__ import annotations

import json
import subprocess
from typing import Final, cast

import pytest
from harness_protocol.client.checks import Desc
from harness_protocol.client.methods import METHODS, Method
from harness_protocol.errors import ContractError, ErrorCode
from tests.harness_protocol.client_samples import has_keys, sample, with_unknown_key
from tests.harness_protocol.client_support import kernel_binary

NOTIFICATIONS: Final = ["kernel.keepalive", "run.event", "run.reset"]


def _kernel_table() -> dict[str, object]:
    text = subprocess.run(
        [str(kernel_binary()), "--methods"], capture_output=True, check=True, text=True
    ).stdout
    table: object = json.loads(text)
    assert isinstance(table, dict) and "methods" in table, "--methods prints no methods object"
    return cast(dict[str, object], table)


def _rows() -> list[dict[str, object]]:
    return cast(list[dict[str, object]], _kernel_table()["methods"])


def _refusal(check: object, value: object) -> ErrorCode:
    """The code the check refuses the value with; the test fails when the check accepts it."""
    assert callable(check)
    try:
        check(value)
    except ContractError as error:
        return error.code
    raise AssertionError("the value was accepted")


def test_names_the_same_methods_in_both_directions() -> None:
    kernel = sorted(str(row["method"]) for row in _rows())
    table = sorted(METHODS)
    assert {"only_kernel": [n for n in kernel if n not in table]} == {"only_kernel": []}
    assert {"only_table": [n for n in table if n not in kernel]} == {"only_table": []}


def test_has_the_same_principals_and_write_flag_for_every_method() -> None:
    mismatched = []
    for row in _rows():
        name = str(row["method"])
        mine: Method | None = METHODS.get(name)
        if mine is None:
            continue
        if sorted(mine.principals) != sorted(cast(list[str], row["principals"])) or (
            mine.writes != row["writes"]
        ):
            mismatched.append(name)
    assert mismatched == []


def test_takes_a_command_id_exactly_where_the_kernel_says_so() -> None:
    mismatched = [
        str(row["method"])
        for row in _rows()
        if str(row["method"]) in METHODS
        and METHODS[str(row["method"])].command_id != row["command_id"]
    ]
    assert mismatched == []


def test_repeats_a_method_exactly_as_the_kernel_says() -> None:
    mismatched = [
        f"{row['method']}: kernel {row.get('repeat')!r}, "
        f"table {METHODS[str(row['method'])].repeat!r}"
        for row in _rows()
        if str(row["method"]) in METHODS and METHODS[str(row["method"])].repeat != row.get("repeat")
    ]
    assert mismatched == []


def test_gives_every_method_a_parameter_type_and_an_answer_type() -> None:
    untyped = [
        str(row["method"]) for row in _rows() if row["params"] is None or row["result"] is None
    ]
    assert untyped == []
    for name, method in METHODS.items():
        assert isinstance(method.params_desc, dict), name
        assert isinstance(method.result_desc, dict), name


def test_names_the_notifications_the_client_reads_and_no_others() -> None:
    notes = cast(list[dict[str, object]], _kernel_table()["notifications"])
    assert sorted(str(note["method"]) for note in notes) == NOTIFICATIONS


@pytest.mark.parametrize("name", sorted(METHODS))
def test_refuses_an_unknown_key_in_the_parameters_and_in_the_answer(name: str) -> None:
    method = METHODS[name]
    params_desc: Desc = method.params_desc
    params = sample(params_desc)
    method.params(params)
    assert _refusal(method.params, with_unknown_key(params_desc, params)) == (
        ErrorCode.SCHEMA_UNKNOWN_FIELD
    )
    result_desc: Desc = method.result_desc
    if result_desc["t"] == "never":
        assert _refusal(method.result, {}) == ErrorCode.SCHEMA_TYPE
        return
    answer = sample(result_desc)
    method.result(answer)
    if not has_keys(result_desc):
        # A scalar answer has no key to add: an object in its place is refused as the wrong type.
        assert _refusal(method.result, {"unknown_field": 1}) == ErrorCode.SCHEMA_TYPE
        return
    assert _refusal(method.result, with_unknown_key(result_desc, answer)) == (
        ErrorCode.SCHEMA_UNKNOWN_FIELD
    )
