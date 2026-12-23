"""The methods of the table: each one's principals-free shape, whether it writes, and the check
of its parameters and its answer. The table is the client's view of the kernel's method table
(crates/harness-kernel/src/table.rs)."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.validate import validate

Shape = Mapping[str, Callable[[object], bool]]


def _is_str(value: object) -> bool:
    return isinstance(value, str)


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_bool(value: object) -> bool:
    return isinstance(value, bool)


def _is_list(value: object) -> bool:
    return isinstance(value, list)


def _is_object(value: object) -> bool:
    return isinstance(value, dict)


def _shape(value: object, shape: Shape) -> None:
    """Checks that the required fields of an object are present with the right type. Extra fields
    are allowed."""
    if not isinstance(value, dict):
        raise ContractError(ErrorCode.SCHEMA_TYPE, "", "must be an object")
    for key, check in shape.items():
        if key not in value:
            raise ContractError(ErrorCode.SCHEMA_REQUIRED, f"/{key}", "is missing")
        if not check(value[key]):
            raise ContractError(ErrorCode.SCHEMA_TYPE, f"/{key}", "has the wrong type")


def named(name: str) -> Callable[[object], None]:
    """A check that uses the contract of the given name."""

    def check(value: object) -> None:
        problem = validate(name, value)
        if problem is not None:
            raise problem

    return check


def _known_keys(value: dict[str, object], allowed: set[str]) -> None:
    # The kernel refuses an unknown field, so the client refuses it too, before the call is sent.
    for key in value:
        if key not in allowed:
            raise ContractError(
                ErrorCode.SCHEMA_UNKNOWN_FIELD, f"/{key}", "is not a field of this call"
            )


def _params(value: object, shape: Shape, optional: Shape | None = None) -> None:
    _shape(value, shape)
    assert isinstance(value, dict)
    allowed = set(shape) | set(optional or {})
    _known_keys(value, allowed)
    for key, check in (optional or {}).items():
        if key in value and not check(value[key]):
            raise ContractError(ErrorCode.SCHEMA_TYPE, f"/{key}", "has the wrong type")


def _check_submit(value: object) -> None:
    _shape(value, {"run": _is_object, "run_token": _is_str})
    assert isinstance(value, dict)
    named("Run")(value["run"])


def _check_events(value: object) -> None:
    _shape(value, {"run_id": _is_str, "events": _is_list, "last_seq": _is_int})
    if isinstance(value, dict) and isinstance(value["events"], list):
        for event in value["events"]:
            named("RunEvent")(event)


def _check_run_id(value: object) -> None:
    named("Id")(value)


@dataclass(frozen=True)
class Method:
    writes: bool
    params: Callable[[object], None]
    result: Callable[[object], None]


def _submit_params(value: object) -> None:
    _params(value, {"command_id": _is_str, "contract": _is_object})
    assert isinstance(value, dict)
    named("Id")(value["command_id"])
    named("TaskContract")(value["contract"])


def _events_params(value: object) -> None:
    _params(value, {"run_id": _is_str}, {"after_seq": _is_int, "limit": _is_int})
    assert isinstance(value, dict)
    _check_run_id(value["run_id"])


def _get_params(value: object) -> None:
    _params(value, {"run_id": _is_str})
    assert isinstance(value, dict)
    _check_run_id(value["run_id"])


def _put_blob_params(value: object) -> None:
    _params(value, {"project_id": _is_str, "retention_class": _is_str, "data_hex": _is_str})
    assert isinstance(value, dict)
    if value["retention_class"] not in ("temporary", "session", "evidence", "permanent"):
        raise ContractError(ErrorCode.SCHEMA_ENUM, "/retention_class", "is not a retention class")


def _get_blob_params(value: object) -> None:
    _params(value, {"project_id": _is_str, "sha256": _is_str, "offset": _is_int, "length": _is_int})


def _empty_params(value: object) -> None:
    _params(value, {})


def _shape_of(shape: Shape) -> Callable[[object], None]:
    def check(value: object) -> None:
        _shape(value, shape)

    return check


METHODS: Final[dict[str, Method]] = {
    "kernel.ping": Method(False, _empty_params, _shape_of({"pong": _is_bool})),
    "kernel.version": Method(
        False, _empty_params, _shape_of({"server_version": _is_str, "protocol": _is_object})
    ),
    "kernel.health": Method(False, _empty_params, _shape_of({"instance_id": _is_str})),
    "run.submit": Method(True, _submit_params, _check_submit),
    "run.get": Method(False, _get_params, named("Run")),
    "run.events": Method(False, _events_params, _check_events),
    "store.put_blob": Method(
        True, _put_blob_params, _shape_of({"sha256": _is_str, "bytes": _is_int})
    ),
    "store.get_blob": Method(
        False,
        _get_blob_params,
        _shape_of(
            {
                "sha256": _is_str,
                "project_id": _is_str,
                "total": _is_int,
                "offset": _is_int,
                "length": _is_int,
                "data_hex": _is_str,
            }
        ),
    ),
}
