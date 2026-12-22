"""The validator (ADR 0001): one walk over the embedded schemas, stopping at the first error.

The order of checks is the one of the decision record, so every language reports the same code and
path.
"""

from __future__ import annotations

import math
import re
from typing import Final

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.rules import SAFE_MAX, deep_equal, is_date_time
from harness_protocol.schema import JsonObject, definitions

MAX_DEPTH: Final = 64


def validate(name: str, value: object) -> ContractError | None:
    """None when the value is valid. Otherwise the first error, with its code and JSON pointer."""
    table = definitions()
    node = table.get(name)
    if node is None:
        return ContractError(ErrorCode.UNKNOWN_TYPE, "", f"there is no type {name}")
    try:
        _Checker(table).check(node, value, "", 0)
    except ContractError as error:
        return error
    return None


def escape(key: str) -> str:
    return key.replace("~", "~0").replace("/", "~1")


def _kind(value: object) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number" if not isinstance(value, float) or math.isfinite(value) else "invalid"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return "invalid"


def _integral(value: object) -> bool:
    return isinstance(value, int) or (isinstance(value, float) and value.is_integer())


def _fail(code: ErrorCode, path: str, message: str = "") -> ContractError:
    return ContractError(code, path, message)


class _Checker:
    def __init__(self, table: dict[str, JsonObject]) -> None:
        self.table = table

    def resolve(self, node: JsonObject) -> JsonObject:
        ref = str(node["$ref"])
        return self.table[ref.rsplit("/", 1)[-1]]

    def enter(self, value: object, path: str, depth: int) -> None:
        if isinstance(value, list | dict) and depth + 1 > MAX_DEPTH:
            raise _fail(ErrorCode.SCHEMA_DEPTH, path, f"nested deeper than {MAX_DEPTH} levels")

    def check(self, node: JsonObject, value: object, path: str, depth: int) -> None:
        if "$ref" in node:
            self.check(self.resolve(node), value, path, depth)
            return
        if node.get("x-any") is True:
            if node.get("type") == "object" and not isinstance(value, dict):
                raise _fail(ErrorCode.SCHEMA_TYPE, path, "an object is expected")
            self.free(value, path, depth)
            return
        if "oneOf" in node:
            self.union(node, value, path, depth)
            return
        declared = node["type"]
        nullable = isinstance(declared, list)
        kind = next(item for item in declared if item != "null") if nullable else declared
        if value is None:
            if nullable:
                return
            raise _fail(ErrorCode.SCHEMA_TYPE, path, "null is not allowed here")
        actual = _kind(value)
        if kind == "integer":
            if actual != "number" or not _integral(value):
                raise _fail(ErrorCode.SCHEMA_TYPE, path, "a whole number is expected")
        elif kind == "number":
            if actual != "number":
                raise _fail(ErrorCode.SCHEMA_TYPE, path, "a number is expected")
        elif actual != kind:
            raise _fail(ErrorCode.SCHEMA_TYPE, path, f"{kind} is expected")
        self.enter(value, path, depth)
        if kind == "string":
            self.string(node, value, path)
        elif kind in ("integer", "number"):
            self.number(node, kind, value, path)
        elif kind == "boolean":
            self.const(node, value, path)
        elif kind == "array" and isinstance(value, list):
            self.array(node, value, path, depth)
        elif isinstance(value, dict):
            self.record(node, value, path, depth)

    def const(self, node: JsonObject, value: object, path: str) -> None:
        if "const" in node and not deep_equal(node["const"], value):
            raise _fail(ErrorCode.SCHEMA_CONST, path, "not the fixed value")

    def string(self, node: JsonObject, value: object, path: str) -> None:
        if not isinstance(value, str):
            raise _fail(ErrorCode.SCHEMA_TYPE, path, "a text is expected")
        self.const(node, value, path)
        if "enum" in node and value not in node["enum"]:
            code = ErrorCode(node["x-error"]) if "x-error" in node else ErrorCode.SCHEMA_ENUM
            raise _fail(code, path, "not one of the allowed values")
        length = len(value)
        if "minLength" in node and length < node["minLength"]:
            raise _fail(ErrorCode.SCHEMA_LENGTH, path, "too short")
        if "maxLength" in node and length > node["maxLength"]:
            raise _fail(ErrorCode.SCHEMA_LENGTH, path, "too long")
        if "pattern" in node and re.fullmatch(node["pattern"], value) is None:
            raise _fail(ErrorCode.SCHEMA_PATTERN, path, "does not match the pattern")
        if node.get("format") == "date-time" and not is_date_time(value):
            raise _fail(ErrorCode.SCHEMA_FORMAT, path, "not a UTC date-time")

    def number(self, node: JsonObject, kind: str, value: object, path: str) -> None:
        if not isinstance(value, int | float):
            raise _fail(ErrorCode.SCHEMA_TYPE, path, "a number is expected")
        self.const(node, value, path)
        if kind == "integer" and abs(value) > SAFE_MAX:
            raise _fail(ErrorCode.SCHEMA_RANGE, path, "outside the safe integer range")
        if "minimum" in node and value < node["minimum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, path, "too small")
        if "maximum" in node and value > node["maximum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, path, "too large")
        if "exclusiveMinimum" in node and value <= node["exclusiveMinimum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, path, "too small")

    def array(self, node: JsonObject, value: list[object], path: str, depth: int) -> None:
        if "minItems" in node and len(value) < node["minItems"]:
            raise _fail(ErrorCode.SCHEMA_ITEMS, path, "too few items")
        if "maxItems" in node and len(value) > node["maxItems"]:
            raise _fail(ErrorCode.SCHEMA_ITEMS, path, "too many items")
        for index, item in enumerate(value):
            self.check(node["items"], item, f"{path}/{index}", depth + 1)
        if node.get("uniqueItems") is True:
            for later in range(1, len(value)):
                if any(deep_equal(value[earlier], value[later]) for earlier in range(later)):
                    raise _fail(ErrorCode.SCHEMA_UNIQUE, f"{path}/{later}", "the same item twice")

    def record(self, node: JsonObject, value: dict[str, object], path: str, depth: int) -> None:
        if "properties" not in node:
            pattern = node.get("x-key-pattern")
            for key in sorted(value):
                child = f"{path}/{escape(key)}"
                if isinstance(pattern, str) and re.fullmatch(pattern, key) is None:
                    raise _fail(ErrorCode.SCHEMA_PATTERN, child, "the key does not match")
                self.check(node["additionalProperties"], value[key], child, depth + 1)
            return
        properties = node["properties"]
        for name in node.get("required", []):
            if name not in value:
                raise _fail(ErrorCode.SCHEMA_REQUIRED, path, f"{name} is missing")
        unknown = sorted(key for key in value if key not in properties)
        if unknown:
            raise _fail(
                ErrorCode.SCHEMA_UNKNOWN_FIELD, f"{path}/{escape(unknown[0])}", "unknown field"
            )
        for name, child_node in properties.items():
            if name in value:
                self.check(child_node, value[name], f"{path}/{escape(name)}", depth + 1)

    def union(self, node: JsonObject, value: object, path: str, depth: int) -> None:
        if not isinstance(value, dict):
            raise _fail(ErrorCode.SCHEMA_TYPE, path, "an object is expected")
        self.enter(value, path, depth)
        discriminator = str(node["x-discriminator"])
        if discriminator not in value:
            raise _fail(ErrorCode.SCHEMA_REQUIRED, path, f"{discriminator} is missing")
        chosen = value[discriminator]
        where = f"{path}/{escape(discriminator)}"
        if not isinstance(chosen, str):
            raise _fail(ErrorCode.SCHEMA_TYPE, where, "a text is expected")
        for ref in node["oneOf"]:
            variant = self.resolve(ref)
            fixed = variant["properties"][discriminator]
            if fixed.get("const") == chosen:
                self.check(variant, value, path, depth)
                return
        raise _fail(ErrorCode.SCHEMA_VARIANT, where, "not a known kind")

    def free(self, value: object, path: str, depth: int) -> None:
        """Any JSON. The only rule is the depth limit, applied in sorted key order."""
        kind = _kind(value)
        if kind == "invalid":
            raise _fail(ErrorCode.SCHEMA_TYPE, path, "not JSON")
        self.enter(value, path, depth)
        if isinstance(value, list):
            for index, item in enumerate(value):
                self.free(item, f"{path}/{index}", depth + 1)
        elif isinstance(value, dict):
            for key in sorted(value):
                self.free(value[key], f"{path}/{escape(key)}", depth + 1)
