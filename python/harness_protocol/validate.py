"""The validator (ADR 0001): one walk over the embedded schemas, stopping at the first error.

The order of checks is the one of the decision record, so every language reports the same code and
path.
"""

from __future__ import annotations

import re
from typing import Final

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.kind import JsonKind, Place, is_well_formed, kind_of, pointer
from harness_protocol.rules import SAFE_MAX, deep_equal, first_repeated, is_date_time
from harness_protocol.schema import JsonObject, definitions

MAX_DEPTH: Final = 64


def validate(name: str, value: object) -> ContractError | None:
    """None when the value is valid. Otherwise the first error, with its code and JSON pointer."""
    table = definitions()
    node = table.get(name)
    if node is None:
        return ContractError(ErrorCode.UNKNOWN_TYPE, "", f"there is no type {name}")
    try:
        _Checker(table).check(node, value, None, 0)
    except ContractError as error:
        return error
    return None


def _integral(value: object) -> bool:
    return isinstance(value, int) or (isinstance(value, float) and value.is_integer())


def _fail(code: ErrorCode, at: Place, message: str) -> ContractError:
    return ContractError(code, pointer(at), message)


def _json_kind(value: object, at: Place) -> JsonKind:
    """The JSON kind of the value. What JSON cannot hold is refused here, before any rule of the
    schema."""
    kind = kind_of(value)
    if kind is None:
        raise _fail(ErrorCode.SCHEMA_TYPE, at, "not a JSON value")
    if not is_well_formed(value):
        raise _fail(ErrorCode.JSON_UNICODE, at, "half a surrogate pair is not text")
    return kind


class _Checker:
    def __init__(self, table: dict[str, JsonObject]) -> None:
        self.table = table

    def resolve(self, node: JsonObject) -> JsonObject:
        ref = str(node["$ref"])
        return self.table[ref.rsplit("/", 1)[-1]]

    def enter(self, value: object, at: Place, depth: int) -> None:
        if isinstance(value, list | dict) and depth + 1 > MAX_DEPTH:
            raise _fail(ErrorCode.SCHEMA_DEPTH, at, f"nested deeper than {MAX_DEPTH} levels")

    def check(self, node: JsonObject, value: object, at: Place, depth: int) -> None:
        if "$ref" in node:
            self.check(self.resolve(node), value, at, depth)
            return
        actual = _json_kind(value, at)
        if node.get("x-any") is True:
            if node.get("type") == "object" and not isinstance(value, dict):
                raise _fail(ErrorCode.SCHEMA_TYPE, at, "an object is expected")
            self.free(value, at, depth)
            return
        if "oneOf" in node:
            self.union(node, value, at, depth)
            return
        declared = node["type"]
        nullable = isinstance(declared, list)
        kind = next(item for item in declared if item != "null") if nullable else declared
        if value is None:
            if nullable:
                return
            raise _fail(ErrorCode.SCHEMA_TYPE, at, "null is not allowed here")
        if kind == "integer":
            if actual != "number" or not _integral(value):
                raise _fail(ErrorCode.SCHEMA_TYPE, at, "a whole number is expected")
        elif kind == "number":
            if actual != "number":
                raise _fail(ErrorCode.SCHEMA_TYPE, at, "a number is expected")
        elif actual != kind:
            raise _fail(ErrorCode.SCHEMA_TYPE, at, f"{kind} is expected")
        self.enter(value, at, depth)
        if kind == "string":
            self.string(node, value, at)
        elif kind in ("integer", "number"):
            self.number(node, kind, value, at)
        elif kind == "boolean":
            self.const(node, value, at)
        elif kind == "array" and isinstance(value, list):
            self.array(node, value, at, depth)
        elif isinstance(value, dict):
            self.record(node, value, at, depth)

    def const(self, node: JsonObject, value: object, at: Place) -> None:
        if "const" in node and not deep_equal(node["const"], value):
            raise _fail(ErrorCode.SCHEMA_CONST, at, "not the fixed value")

    def string(self, node: JsonObject, value: object, at: Place) -> None:
        if not isinstance(value, str):
            raise _fail(ErrorCode.SCHEMA_TYPE, at, "a text is expected")
        self.const(node, value, at)
        if "enum" in node and value not in node["enum"]:
            code = ErrorCode(node["x-error"]) if "x-error" in node else ErrorCode.SCHEMA_ENUM
            raise _fail(code, at, "not one of the allowed values")
        length = len(value)
        if "minLength" in node and length < node["minLength"]:
            raise _fail(ErrorCode.SCHEMA_LENGTH, at, "too short")
        if "maxLength" in node and length > node["maxLength"]:
            raise _fail(ErrorCode.SCHEMA_LENGTH, at, "too long")
        if "pattern" in node and re.fullmatch(node["pattern"], value) is None:
            raise _fail(ErrorCode.SCHEMA_PATTERN, at, "does not match the pattern")
        if node.get("format") == "date-time" and not is_date_time(value):
            raise _fail(ErrorCode.SCHEMA_FORMAT, at, "not a UTC date-time")

    def number(self, node: JsonObject, kind: str, value: object, at: Place) -> None:
        if not isinstance(value, int | float):
            raise _fail(ErrorCode.SCHEMA_TYPE, at, "a number is expected")
        self.const(node, value, at)
        if kind == "integer" and abs(value) > SAFE_MAX:
            raise _fail(ErrorCode.SCHEMA_RANGE, at, "outside the safe integer range")
        if "minimum" in node and value < node["minimum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, at, "too small")
        if "maximum" in node and value > node["maximum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, at, "too large")
        if "exclusiveMinimum" in node and value <= node["exclusiveMinimum"]:
            raise _fail(ErrorCode.SCHEMA_RANGE, at, "too small")

    def array(self, node: JsonObject, value: list[object], at: Place, depth: int) -> None:
        if "minItems" in node and len(value) < node["minItems"]:
            raise _fail(ErrorCode.SCHEMA_ITEMS, at, "too few items")
        if "maxItems" in node and len(value) > node["maxItems"]:
            raise _fail(ErrorCode.SCHEMA_ITEMS, at, "too many items")
        for index, item in enumerate(value):
            self.check(node["items"], item, (at, index), depth + 1)
        if node.get("uniqueItems") is True:
            later = first_repeated(value)
            if later is not None:
                raise _fail(ErrorCode.SCHEMA_UNIQUE, (at, later), "the same item twice")

    def record(self, node: JsonObject, value: dict[str, object], at: Place, depth: int) -> None:
        if "properties" not in node:
            pattern = node.get("x-key-pattern")
            for key in sorted(value):
                child = (at, key)
                if isinstance(pattern, str) and re.fullmatch(pattern, key) is None:
                    raise _fail(ErrorCode.SCHEMA_PATTERN, child, "the key does not match")
                self.check(node["additionalProperties"], value[key], child, depth + 1)
            return
        properties = node["properties"]
        for name in node.get("required", []):
            if name not in value:
                raise _fail(ErrorCode.SCHEMA_REQUIRED, at, f"{name} is missing")
        unknown = sorted(key for key in value if key not in properties)
        if unknown:
            raise _fail(ErrorCode.SCHEMA_UNKNOWN_FIELD, (at, unknown[0]), "unknown field")
        for name, child_node in properties.items():
            if name in value:
                self.check(child_node, value[name], (at, name), depth + 1)

    def union(self, node: JsonObject, value: object, at: Place, depth: int) -> None:
        if not isinstance(value, dict):
            raise _fail(ErrorCode.SCHEMA_TYPE, at, "an object is expected")
        self.enter(value, at, depth)
        discriminator = str(node["x-discriminator"])
        if discriminator not in value:
            raise _fail(ErrorCode.SCHEMA_REQUIRED, at, f"{discriminator} is missing")
        chosen = value[discriminator]
        where = (at, discriminator)
        if not isinstance(chosen, str):
            raise _fail(ErrorCode.SCHEMA_TYPE, where, "a text is expected")
        for ref in node["oneOf"]:
            variant = self.resolve(ref)
            fixed = variant["properties"][discriminator]
            if fixed.get("const") == chosen:
                self.check(variant, value, at, depth)
                return
        raise _fail(ErrorCode.SCHEMA_VARIANT, where, "not a known kind")

    def free(self, value: object, at: Place, depth: int) -> None:
        """Any JSON. The only rule is the depth limit, applied in sorted key order."""
        _json_kind(value, at)
        self.enter(value, at, depth)
        if isinstance(value, list):
            for index, item in enumerate(value):
                self.free(item, (at, index), depth + 1)
        elif isinstance(value, dict):
            for key in sorted(value):
                self.free(value[key], (at, key), depth + 1)
