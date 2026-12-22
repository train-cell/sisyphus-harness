"""Typed decoding: the value is validated first, then the typed model is built (ADR 0001)."""

from __future__ import annotations

import pydantic as pd

from harness_protocol.contracts_generated import TYPE_ADAPTERS
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.validate import validate


def decode[M: pd.BaseModel](target: type[M], value: object) -> M:
    """The typed model of a type, named by the class name. Raises ContractError if the value is
    refused."""
    refused = validate(target.__name__, value)
    if refused is not None:
        raise refused
    try:
        return target.model_validate(_with_int_numbers(value), strict=True)
    except pd.ValidationError as error:
        raise ContractError(ErrorCode.SCHEMA_TYPE, "", str(error.errors()[0]["msg"])) from error


def decode_named(name: str, value: object) -> object:
    """The typed value of any contract type, by name. Used for types that are not models."""
    refused = validate(name, value)
    if refused is not None:
        raise refused
    try:
        return TYPE_ADAPTERS[name].validate_python(_with_int_numbers(value), strict=True)
    except pd.ValidationError as error:
        raise ContractError(ErrorCode.SCHEMA_TYPE, "", str(error.errors()[0]["msg"])) from error


def encode_named(name: str, typed: object) -> object:
    """The JSON of a typed value. Fields that were not given stay out, so null and missing
    differ."""
    dumped: object = TYPE_ADAPTERS[name].dump_python(
        typed, mode="json", by_alias=True, exclude_unset=True
    )
    if not _is_json(dumped):
        raise ValueError(f"{name} did not dump to JSON")
    return dumped


def _is_json(value: object) -> bool:
    if value is None or isinstance(value, bool | int | float | str):
        return True
    if isinstance(value, list):
        return all(_is_json(item) for item in value)
    if isinstance(value, dict):
        return all(isinstance(key, str) and _is_json(item) for key, item in value.items())
    return False


def _with_int_numbers(value: object) -> object:
    """Whole numbers in the safe range become int, so strict integer fields accept them."""
    if isinstance(value, float) and value.is_integer() and abs(value) <= 2**53 - 1:
        return int(value)
    if isinstance(value, list):
        return [_with_int_numbers(item) for item in value]
    if isinstance(value, dict):
        return {key: _with_int_numbers(item) for key, item in value.items()}
    return value
