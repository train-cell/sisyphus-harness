"""Stable error codes and the error type of the contract validators (ADR 0001)."""

from __future__ import annotations

from enum import StrEnum


class ErrorCode(StrEnum):
    """Every code the three languages return. The same input gives the same code in all of them."""

    SCHEMA_TYPE = "ERR_SCHEMA_TYPE"
    SCHEMA_REQUIRED = "ERR_SCHEMA_REQUIRED"
    SCHEMA_UNKNOWN_FIELD = "ERR_SCHEMA_UNKNOWN_FIELD"
    SCHEMA_CONST = "ERR_SCHEMA_CONST"
    SCHEMA_ENUM = "ERR_SCHEMA_ENUM"
    SCHEMA_LENGTH = "ERR_SCHEMA_LENGTH"
    SCHEMA_PATTERN = "ERR_SCHEMA_PATTERN"
    SCHEMA_FORMAT = "ERR_SCHEMA_FORMAT"
    SCHEMA_RANGE = "ERR_SCHEMA_RANGE"
    SCHEMA_ITEMS = "ERR_SCHEMA_ITEMS"
    SCHEMA_UNIQUE = "ERR_SCHEMA_UNIQUE"
    SCHEMA_VARIANT = "ERR_SCHEMA_VARIANT"
    SCHEMA_DEPTH = "ERR_SCHEMA_DEPTH"
    UNKNOWN_TYPE = "ERR_UNKNOWN_TYPE"
    JSON_SYNTAX = "ERR_JSON_SYNTAX"
    JSON_DUPLICATE_KEY = "ERR_JSON_DUPLICATE_KEY"
    JSON_NUMBER = "ERR_JSON_NUMBER"
    JSON_DEPTH = "ERR_JSON_DEPTH"
    JSON_UNICODE = "ERR_JSON_UNICODE"
    JSON_SIZE = "ERR_JSON_SIZE"
    UNKNOWN_PERMISSION = "ERR_UNKNOWN_PERMISSION"
    UNKNOWN_ACTION = "ERR_UNKNOWN_ACTION"
    PROTOCOL_VERSION = "ERR_PROTOCOL_VERSION"


class ContractError(Exception):
    """A value or a text is refused. `path` is a JSON pointer (RFC 6901), empty for the whole
    value."""

    def __init__(self, code: ErrorCode, path: str = "", message: str = "") -> None:
        super().__init__(f"{code.value} at {path or '/'}: {message or code.value}")
        self.code = code
        self.path = path
        self.message = message
