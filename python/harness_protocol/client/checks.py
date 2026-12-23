"""The checkers of the method table, read from methods.json.

Each description says what a value must be. The rules are those of
packages/protocol/src/client/checks.ts, so the same value is refused with the same code and pointer
in both languages. A refused value raises ContractError, with the code and the JSON pointer of the
member."""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.validate import validate

Desc = Mapping[str, object]

_MAX_SAFE_INTEGER = 2**53 - 1
_JSON_DEPTH = 64


def check(desc: Desc, value: object, path: str = "") -> None:
    """Accepts the value or raises ContractError for it. `path` is the JSON pointer of the value."""
    kind = desc["t"]
    if kind == "str":
        if not isinstance(value, str):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be text")
    elif kind == "int":
        if not _is_int(value):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a whole number")
    elif kind == "num":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a number")
        if not math.isfinite(value):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a number")
    elif kind == "bool":
        if not isinstance(value, bool):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be true or false")
    elif kind == "lit":
        expected = desc["v"]
        if type(value) is not type(expected) or value != expected:
            raise ContractError(ErrorCode.SCHEMA_CONST, path, f"must be {expected!r}")
    elif kind == "enum":
        allowed = desc["v"]
        if not isinstance(allowed, list) or not isinstance(value, str) or value not in allowed:
            raise ContractError(ErrorCode.SCHEMA_ENUM, path, "must be one of the enumeration")
    elif kind == "list":
        if not isinstance(value, list):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a list")
        item = _desc(desc["of"])
        for index, entry in enumerate(value):
            check(item, entry, f"{path}/{index}")
    elif kind == "tuple":
        items = desc["items"]
        if not isinstance(items, list) or not isinstance(value, list) or len(value) != len(items):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a list of the right members")
        for index, (part, entry) in enumerate(zip(items, value, strict=True)):
            check(_desc(part), entry, f"{path}/{index}")
    elif kind == "contract":
        problem = validate(str(desc["name"]), value)
        if problem is not None:
            raise ContractError(problem.code, f"{path}{problem.path}", problem.message)
    elif kind == "command":
        _command(desc, value, path)
    elif kind == "optional":
        check(_desc(desc["of"]), value, path)
    elif kind == "nullable":
        if value is not None:
            check(_desc(desc["of"]), value, path)
    elif kind == "object":
        _object(desc, value, path)
    elif kind == "json":
        _json(value, path, 0)
    elif kind == "never":
        raise ContractError(ErrorCode.SCHEMA_TYPE, path, "this method never answers with a result")
    else:
        raise TypeError(f"unknown description {kind!r}")


def named(name: str) -> Callable[[object], None]:
    """A checker of the generated contract of this name."""

    def accept(value: object) -> None:
        checked_contract(name, value)

    return accept


def checked_contract(name: str, value: object) -> None:
    """Accepts a value of the generated contract of this name, or raises the contract's error."""
    problem = validate(name, value)
    if problem is not None:
        raise problem


def _command(desc: Desc, value: object, path: str) -> None:
    """A write's parameters. A command_id of the envelope is checked as an ID; the rest is checked
    as the inner description. The kernel keeps command_id only for a contract that names it, and
    the description says so (`keeps`)."""
    inner = _desc(desc["of"])
    if isinstance(value, dict) and "command_id" in value:
        problem = validate("Id", value["command_id"])
        if problem is not None:
            raise ContractError(problem.code, f"{path}/command_id{problem.path}", problem.message)
        if desc.get("keeps") is True:
            check(inner, value, path)
        else:
            check(inner, {key: entry for key, entry in value.items() if key != "command_id"}, path)
    else:
        check(inner, value, path)


def _object(desc: Desc, value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be an object")
    fields = desc["fields"]
    if not isinstance(fields, dict):
        raise TypeError("an object description needs its fields")
    for key, field in fields.items():
        field_desc = _desc(field)
        if key not in value:
            if field_desc["t"] == "optional":
                continue
            raise ContractError(ErrorCode.SCHEMA_REQUIRED, f"{path}/{key}", "is missing")
        check(field_desc, value[key], f"{path}/{key}")
    for key in value:
        if key not in fields:
            raise ContractError(
                ErrorCode.SCHEMA_UNKNOWN_FIELD, f"{path}/{key}", "is not a field of this method"
            )


def _json(value: object, path: str, depth: int) -> None:
    if depth > _JSON_DEPTH:
        raise ContractError(ErrorCode.SCHEMA_RANGE, path, "is nested too deeply")
    if value is None or isinstance(value, (str, bool)):
        return
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be a finite number")
        return
    if isinstance(value, list):
        for index, entry in enumerate(value):
            _json(entry, f"{path}/{index}", depth + 1)
        return
    if isinstance(value, dict):
        for key, entry in value.items():
            _json(entry, f"{path}/{key}", depth + 1)
        return
    raise ContractError(ErrorCode.SCHEMA_TYPE, path, "must be JSON")


def _desc(value: object) -> Desc:
    if not isinstance(value, dict):
        raise TypeError("a description is an object")
    return value


def _is_int(value: object) -> bool:
    return (
        isinstance(value, int) and not isinstance(value, bool) and abs(value) <= _MAX_SAFE_INTEGER
    )
