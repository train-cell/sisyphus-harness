"""The Python method table against the kernel's own table, and the unknown-key rule per method.

`harness-kernel --methods` prints one JSON object: `methods` (one row per registered method:
principals, writes, repeat, parameter and answer type names), `shapes` (the members of the types
that are not contracts), and `notifications`. The Python table must name the same methods, in both
directions, with the same principals, write flag, repeat rule and type names; each shape's members
must be the table's fields; each contract name must be the table's contract; and a write that
repeats by command_id or by key must carry its parameters in the command envelope, and no other.
This is the same test as packages/protocol/test/client/methods-table.test.ts."""

from __future__ import annotations

import json
import subprocess
from typing import Final, cast

import pytest
from harness_protocol.client.checks import Desc
from harness_protocol.client.methods import METHODS, Method
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.schema import definitions
from tests.harness_protocol.client_samples import has_keys, sample, with_unknown_key
from tests.harness_protocol.client_support import kernel_binary

NOTIFICATIONS: Final = ["kernel.keepalive", "run.event", "run.reset"]
WRAPPERS: Final = ("command", "optional", "nullable", "list")
PRIMITIVE_KIND: Final = {"string": "str", "integer": "int", "boolean": "bool", "number": "num"}


def _kernel_table() -> dict[str, object]:
    text = subprocess.run(
        [str(kernel_binary()), "--methods"], capture_output=True, check=True, text=True
    ).stdout
    table: object = json.loads(text)
    assert isinstance(table, dict) and "methods" in table, "--methods prints no methods object"
    return cast(dict[str, object], table)


def _rows() -> list[dict[str, object]]:
    return cast(list[dict[str, object]], _kernel_table()["methods"])


def _shapes() -> dict[str, dict[str, object]]:
    shapes = cast(list[dict[str, object]], _kernel_table()["shapes"])
    return {str(shape["name"]): cast(dict[str, object], shape["members"]) for shape in shapes}


def _core(desc: Desc) -> Desc:
    """The description without its wrappers: the command envelope, optional, nullable and list."""
    current = desc
    while current["t"] in WRAPPERS:
        current = cast(Desc, current["of"])
    return current


def _base(kernel_type: str) -> str:
    """The name of a kernel type without its nullable mark or brackets."""
    name = kernel_type.removesuffix("|null")
    return name[1:-1] if name.startswith("[") and name.endswith("]") else name


def _type_side(row: dict[str, object]) -> list[tuple[str, str]]:
    """The (side, kernel type) pairs of a row that names a type."""
    return [
        (side, str(row[side])) for side in ("params", "result") if row[side] not in (None, "none")
    ]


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


def test_repeats_a_method_exactly_as_the_kernel_says() -> None:
    mismatched = [
        f"{row['method']}: kernel {row.get('repeat') or 'none'!r}, "
        f"table {METHODS[str(row['method'])].repeat!r}"
        for row in _rows()
        if str(row["method"]) in METHODS
        and METHODS[str(row["method"])].repeat != (row.get("repeat") or "none")
    ]
    assert mismatched == []


def test_names_the_same_parameter_and_answer_types_for_every_method() -> None:
    mismatched = [
        str(row["method"])
        for row in _rows()
        if str(row["method"]) in METHODS
        and (
            METHODS[str(row["method"])].params_type != row["params"]
            or METHODS[str(row["method"])].result_type != row["result"]
        )
    ]
    assert mismatched == []


def test_checks_the_members_of_every_shape_the_kernel_names() -> None:
    shapes = _shapes()
    mismatched: list[str] = []
    for row in _rows():
        name = str(row["method"])
        if name not in METHODS:
            continue
        for side, kernel_type in _type_side(row):
            members = shapes.get(_base(kernel_type))
            if members is None:
                continue
            method = METHODS[name]
            desc = _core(method.params_desc if side == "params" else method.result_desc)
            if desc["t"] != "object":
                mismatched.append(f"{name} {side} {kernel_type}: not an object")
                continue
            want = set(members) - {"command_id"}
            have = set(cast(dict[str, object], desc["fields"])) - {"command_id"}
            if want != have:
                mismatched.append(f"{name} {side} {kernel_type}: {sorted(want ^ have)}")
    assert mismatched == []


def test_checks_that_every_contract_the_kernel_names_is_the_tables_contract() -> None:
    shapes = _shapes()
    contracts = definitions()
    mismatched: list[str] = []
    for row in _rows():
        name = str(row["method"])
        if name not in METHODS:
            continue
        for side, kernel_type in _type_side(row):
            base = _base(kernel_type)
            if base in shapes:
                continue
            method = METHODS[name]
            desc = _core(method.params_desc if side == "params" else method.result_desc)
            if base not in contracts:
                if desc["t"] != PRIMITIVE_KIND.get(base):
                    mismatched.append(f"{name} {side} {kernel_type}")
            elif desc["t"] != "contract" or desc["name"] != base:
                mismatched.append(f"{name} {side} {kernel_type}")
    assert mismatched == []


def test_wraps_the_parameters_of_every_write_that_repeats_by_command_id_or_key_and_no_other() -> (
    None
):
    mismatched = [
        str(row["method"])
        for row in _rows()
        if str(row["method"]) in METHODS
        and (METHODS[str(row["method"])].params_desc["t"] == "command")
        != (row.get("repeat") in ("command_id", "same_key"))
    ]
    assert mismatched == []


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
