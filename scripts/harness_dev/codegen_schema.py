"""Read `schemas/*.schema.json` and refuse anything outside the dialect of ADR 0001.

The result is a small intermediate model that the three generators share. Every refusal names the
file and the JSON pointer of the keyword, so a schema author can find it at once.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from harness_dev.codegen_names import (
    NAME_PATTERN,
    PROPERTY_PATTERN,
    normalize_pattern,
    pascal_case,
    pointer_escape,
)

SCHEMA_URI = "https://json-schema.org/draft/2020-12/schema"
SCHEMA_SUFFIX = ".schema.json"
SAFE_MAX = 2**53 - 1
ERROR_CODES = ("ERR_UNKNOWN_PERMISSION", "ERR_UNKNOWN_ACTION")
SCALAR_KINDS = ("string", "integer", "number", "boolean")
SEMVER = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
REF = re.compile(r"^(?:([A-Za-z0-9][A-Za-z0-9._-]*\.schema\.json))?#/\$defs/([A-Za-z0-9]+)$")


class SchemaError(Exception):
    """A schema file is outside the dialect. Exit code 2 of the generator."""

    def __init__(self, file: str, pointer: str, message: str) -> None:
        super().__init__(f"{file} at {pointer or '/'}: {message}")
        self.file = file
        self.pointer = pointer


@dataclass(frozen=True)
class Ref:
    target: str
    file: str | None = None


@dataclass(frozen=True)
class Scalar:
    kind: str
    nullable: bool = False
    const: str | int | float | bool | None = None
    enum: tuple[str, ...] | None = None
    error_code: str | None = None
    min_length: int | None = None
    max_length: int | None = None
    pattern: str | None = None
    format: str | None = None
    minimum: float | None = None
    maximum: float | None = None
    exclusive_minimum: float | None = None


@dataclass(frozen=True)
class Array:
    items: Type
    nullable: bool = False
    min_items: int | None = None
    max_items: int | None = None
    unique: bool = False


@dataclass(frozen=True)
class AnyJson:
    """Any JSON value, `null` included. With `object_only` it is a free object: `{"type": "object",
    "x-any": true}`."""

    object_only: bool = False


@dataclass(frozen=True)
class Property:
    name: str
    type: Type
    required: bool


@dataclass(frozen=True)
class Fields:
    properties: tuple[Property, ...]
    nullable: bool = False


@dataclass(frozen=True)
class MapOf:
    value: Type
    key_pattern: str | None = None
    nullable: bool = False


@dataclass(frozen=True)
class Union:
    variants: tuple[str, ...]
    discriminator: str


Type = Ref | Scalar | Array | AnyJson | Fields | MapOf | Union


@dataclass(frozen=True)
class Definition:
    name: str
    file: str
    body: Type
    synthetic: bool = False


@dataclass(frozen=True)
class SchemaFile:
    name: str
    file: str
    title: str
    description: str
    version: str
    defs: tuple[Definition, ...]
    raw: str = field(repr=False)


class _Loader:
    """Walks one file and collects its definitions; synthetic names are created for inline enums."""

    def __init__(self, file: str) -> None:
        self.file = file
        self.synthetic: list[Definition] = []

    def fail(self, pointer: str, message: str) -> SchemaError:
        return SchemaError(self.file, pointer, message)

    def node(
        self, value: object, pointer: str, owner: str, allowed_inline: bool, top: bool = False
    ) -> Type:
        if not isinstance(value, dict):
            raise self.fail(pointer, "a schema must be an object")
        if "$ref" in value:
            return self.reference(value, pointer)
        if value.get("x-any") is True:
            return self.any_json(value, pointer)
        if "oneOf" in value:
            if not allowed_inline:
                raise self.fail(pointer, "a union must be a $defs entry")
            return self.union(value, pointer)
        if "type" not in value:
            raise self.fail(pointer, 'a schema needs "type", "$ref", "oneOf" or "x-any"')
        kind, nullable = self.type_names(value, pointer)
        if kind == "object":
            if "properties" in value:
                if not allowed_inline:
                    return self.synthetic_object(value, pointer, owner, nullable)
                return self.fields(value, pointer, owner, nullable)
            # A map needs no name: each emitter writes it inline (dict, z.record, BTreeMap).
            return self.map_of(value, pointer, owner, nullable)
        if kind == "array":
            return self.array(value, pointer, owner, nullable)
        return self.scalar(value, pointer, kind, nullable, owner, top)

    def reference(self, value: dict[str, Any], pointer: str) -> Ref:
        allowed = {"$ref", "description", "default"}
        self.only_keys(value, allowed, pointer)
        match = REF.match(value["$ref"]) if isinstance(value["$ref"], str) else None
        if match is None:
            raise self.fail(
                pointer + "/$ref",
                'references must be "#/$defs/Name" or "<file>.schema.json#/$defs/Name"',
            )
        file = match.group(1)
        return Ref(match.group(2), None if file in (None, self.file) else file)

    def any_json(self, value: dict[str, Any], pointer: str) -> AnyJson:
        self.only_keys(value, {"x-any", "type", "description", "default"}, pointer)
        if "type" in value and value["type"] != "object":
            raise self.fail(pointer + "/type", 'x-any objects must have type "object" or none')
        return AnyJson(object_only="type" in value)

    def type_names(self, value: dict[str, Any], pointer: str) -> tuple[str, bool]:
        declared = value["type"]
        if isinstance(declared, str):
            names = [declared]
        elif isinstance(declared, list) and len(declared) == 2 and "null" in declared:
            names = [name for name in declared if name != "null"]
            if len(names) != 1 or not isinstance(names[0], str):
                raise self.fail(pointer + "/type", 'a nullable type is one type plus "null"')
        else:
            raise self.fail(pointer + "/type", 'type must be one type, or one type plus "null"')
        kind = names[0]
        if kind not in (*SCALAR_KINDS, "object", "array"):
            raise self.fail(pointer + "/type", f'type "{kind}" is outside the dialect')
        return kind, isinstance(declared, list)

    def only_keys(self, value: dict[str, Any], allowed: set[str], pointer: str) -> None:
        for key in value:
            if key not in allowed:
                raise self.fail(
                    f"{pointer}/{pointer_escape(key)}", f'keyword "{key}" is outside the dialect'
                )

    def scalar(
        self, value: dict[str, Any], pointer: str, kind: str, nullable: bool, owner: str, top: bool
    ) -> Scalar | Ref:
        keys = {"type", "description", "default", "const"}
        if kind == "string":
            keys |= {"enum", "minLength", "maxLength", "pattern", "format", "x-error"}
        elif kind in ("integer", "number"):
            keys |= {"minimum", "maximum", "exclusiveMinimum"}
        self.only_keys(value, keys, pointer)
        if "x-error" in value and ("enum" not in value or value["x-error"] not in ERROR_CODES):
            raise self.fail(
                pointer + "/x-error",
                f"x-error is allowed on an enum, with {', '.join(ERROR_CODES)}",
            )
        const = self.constant(value, pointer, kind)
        enum = self.enum(value, pointer, kind)
        if enum is not None and const is not None:
            raise self.fail(pointer, "const and enum cannot be used together")
        min_length, max_length = self.length(value, pointer, kind)
        pattern = self.pattern(value, pointer, kind)
        format_name = self.format_name(value, pointer, kind)
        minimum, maximum, exclusive = self.bounds(value, pointer, kind)
        scalar = Scalar(
            kind=kind,
            nullable=nullable,
            const=const,
            enum=enum,
            error_code=value.get("x-error"),
            min_length=min_length,
            max_length=max_length,
            pattern=pattern,
            format=format_name,
            minimum=minimum,
            maximum=maximum,
            exclusive_minimum=exclusive,
        )
        if enum is not None and not top:
            return self.synthetic_enum(scalar, owner, pointer)
        return scalar

    def constant(self, value: dict[str, Any], pointer: str, kind: str) -> Any:
        if "const" not in value:
            return None
        const = value["const"]
        valid = {
            "string": isinstance(const, str),
            "boolean": isinstance(const, bool),
            "integer": isinstance(const, int)
            and not isinstance(const, bool)
            and abs(const) <= SAFE_MAX,
            "number": isinstance(const, (int, float)) and not isinstance(const, bool),
        }[kind]
        if not valid:
            raise self.fail(
                pointer + "/const", f"const must be a {kind} value inside the dialect range"
            )
        return const

    def enum(self, value: dict[str, Any], pointer: str, kind: str) -> tuple[str, ...] | None:
        if "enum" not in value:
            return None
        items = value["enum"]
        if kind != "string":
            raise self.fail(pointer + "/enum", "enum is allowed on strings only")
        if not isinstance(items, list) or not items or not all(isinstance(i, str) for i in items):
            raise self.fail(pointer + "/enum", "enum must be a non-empty list of strings")
        if len(set(items)) != len(items):
            raise self.fail(pointer + "/enum", "enum values must be unique")
        return tuple(items)

    def length(
        self, value: dict[str, Any], pointer: str, kind: str
    ) -> tuple[int | None, int | None]:
        found: list[int | None] = []
        for key in ("minLength", "maxLength"):
            if key not in value:
                found.append(None)
                continue
            if kind != "string" or not _is_count(value[key]):
                raise self.fail(
                    f"{pointer}/{key}", f"{key} is allowed on strings, as a whole number"
                )
            found.append(int(value[key]))
        low, high = found
        if low is not None and high is not None and low > high:
            raise self.fail(pointer, "minLength is larger than maxLength")
        return low, high

    def pattern(self, value: dict[str, Any], pointer: str, kind: str) -> str | None:
        if "pattern" not in value:
            return None
        if kind != "string":
            raise self.fail(pointer + "/pattern", "pattern is allowed on strings only")
        raw = value["pattern"]
        if not isinstance(raw, str) or not (
            raw.startswith("^") and raw.endswith("$") and len(raw) >= 2
        ):
            raise self.fail(pointer + "/pattern", "pattern must be written ^...$")
        try:
            return normalize_pattern(raw[1:-1])
        except ValueError as error:
            raise self.fail(pointer + "/pattern", str(error)) from error

    def format_name(self, value: dict[str, Any], pointer: str, kind: str) -> str | None:
        if "format" not in value:
            return None
        if kind != "string" or value["format"] != "date-time":
            raise self.fail(pointer + "/format", 'format must be "date-time" on a string')
        return "date-time"

    def bounds(
        self, value: dict[str, Any], pointer: str, kind: str
    ) -> tuple[float | None, float | None, float | None]:
        found: list[float | None] = []
        for key in ("minimum", "maximum", "exclusiveMinimum"):
            if key not in value:
                found.append(None)
                continue
            number = value[key]
            if (
                kind not in ("integer", "number")
                or isinstance(number, bool)
                or not isinstance(number, (int, float))
            ):
                raise self.fail(f"{pointer}/{key}", f"{key} is allowed on numbers only")
            if kind == "integer" and (number != int(number) or abs(number) > SAFE_MAX):
                raise self.fail(
                    f"{pointer}/{key}",
                    "an integer bound must be a whole number in the dialect range",
                )
            found.append(float(number))
        low, high, exclusive = found
        if low is not None and high is not None and low > high:
            raise self.fail(pointer, "minimum is larger than maximum")
        return low, high, exclusive

    def synthetic_enum(self, scalar: Scalar, owner: str, pointer: str) -> Ref:
        name = self.synthetic_name(owner, pointer)
        self.synthetic.append(Definition(name, self.file, scalar, synthetic=True))
        return Ref(name)

    def synthetic_object(
        self, value: dict[str, Any], pointer: str, owner: str, nullable: bool
    ) -> Ref:
        """An inline object with fixed properties becomes a named definition, like an inline
        enum."""
        name = self.synthetic_name(owner, pointer)
        body = self.fields(value, pointer, name, nullable)
        self.synthetic.append(Definition(name, self.file, body, synthetic=True))
        return Ref(name, None)

    def synthetic_name(self, owner: str, pointer: str) -> str:
        """Owner plus the property names on the way down: TaskLevel for Task/properties/level."""
        parts: list[str] = []
        for token in pointer.split("/")[3:]:
            if token == "properties":
                continue
            if token == "items":
                parts.append("Item")
            elif token == "additionalProperties":
                parts.append("Value")
            else:
                parts.append(pascal_case(pointer_unescape(token)))
        return owner + "".join(parts)

    def array(self, value: dict[str, Any], pointer: str, owner: str, nullable: bool) -> Array:
        self.only_keys(
            value,
            {"type", "items", "minItems", "maxItems", "uniqueItems", "description", "default"},
            pointer,
        )
        if "items" not in value:
            raise self.fail(pointer, "arrays need items")
        items = self.node(value["items"], pointer + "/items", owner, allowed_inline=False)
        low = self.count_key(value, pointer, "minItems")
        high = self.count_key(value, pointer, "maxItems")
        if low is not None and high is not None and low > high:
            raise self.fail(pointer, "minItems is larger than maxItems")
        unique = value.get("uniqueItems", False)
        if not isinstance(unique, bool):
            raise self.fail(pointer + "/uniqueItems", "uniqueItems must be true or false")
        return Array(items, nullable, low, high, unique)

    def count_key(self, value: dict[str, Any], pointer: str, key: str) -> int | None:
        if key not in value:
            return None
        if not _is_count(value[key]):
            raise self.fail(f"{pointer}/{key}", f"{key} must be a whole number of zero or more")
        return int(value[key])

    def fields(self, value: dict[str, Any], pointer: str, owner: str, nullable: bool) -> Fields:
        self.only_keys(
            value,
            {"type", "properties", "required", "additionalProperties", "description", "default"},
            pointer,
        )
        if value.get("additionalProperties") is not False:
            raise self.fail(pointer, 'fixed objects need "additionalProperties": false')
        properties = value["properties"]
        if not isinstance(properties, dict):
            raise self.fail(pointer + "/properties", "properties must be an object")
        required = value.get("required", [])
        if not isinstance(required, list) or not all(isinstance(item, str) for item in required):
            raise self.fail(pointer + "/required", "required must be a list of property names")
        if len(set(required)) != len(required):
            raise self.fail(pointer + "/required", "required names must be unique")
        missing = [item for item in required if item not in properties]
        if missing:
            raise self.fail(pointer + "/required", f"required names no property: {missing[0]}")
        result: list[Property] = []
        for name, child in properties.items():
            child_pointer = f"{pointer}/properties/{pointer_escape(name)}"
            if not PROPERTY_PATTERN.match(name):
                raise self.fail(
                    child_pointer, "property names are letters, digits, dashes and underscores"
                )
            node = self.node(child, child_pointer, owner, allowed_inline=False)
            if isinstance(node, Ref) and node.target == owner and node.file is None:
                raise self.fail(child_pointer, "a type may not refer to itself")
            result.append(Property(name, node, name in required))
        return Fields(tuple(result), nullable)

    def map_of(self, value: dict[str, Any], pointer: str, owner: str, nullable: bool) -> MapOf:
        self.only_keys(
            value,
            {"type", "additionalProperties", "x-key-pattern", "description", "default"},
            pointer,
        )
        schema = value.get("additionalProperties")
        if schema is None or schema is False or schema is True:
            raise self.fail(
                pointer,
                'an object without properties must be a map: "additionalProperties" with a schema',
            )
        node = self.node(schema, pointer + "/additionalProperties", owner, allowed_inline=False)
        if isinstance(node, Fields | MapOf | Union):
            raise self.fail(pointer, "map values must be a $defs entry, not inline")
        key_pattern = None
        if "x-key-pattern" in value:
            raw = value["x-key-pattern"]
            if not isinstance(raw, str) or not (raw.startswith("^") and raw.endswith("$")):
                raise self.fail(pointer + "/x-key-pattern", "x-key-pattern must be written ^...$")
            try:
                key_pattern = normalize_pattern(raw[1:-1])
            except ValueError as error:
                raise self.fail(pointer + "/x-key-pattern", str(error)) from error
        return MapOf(node, key_pattern, nullable)

    def union(self, value: dict[str, Any], pointer: str) -> Union:
        self.only_keys(
            value, {"oneOf", "x-discriminator", "type", "description", "default"}, pointer
        )
        discriminator = value.get("x-discriminator")
        if not isinstance(discriminator, str) or not PROPERTY_PATTERN.match(discriminator):
            raise self.fail(
                pointer + "/x-discriminator", "a union needs x-discriminator with a property name"
            )
        variants = value["oneOf"]
        if not isinstance(variants, list) or not variants:
            raise self.fail(pointer + "/oneOf", "oneOf must be a non-empty list of references")
        names: list[str] = []
        for index, item in enumerate(variants):
            item_pointer = f"{pointer}/oneOf/{index}"
            if (
                not isinstance(item, dict)
                or set(item) - {"$ref", "description", "default"}
                or "$ref" not in item
            ):
                raise self.fail(item_pointer, "each union variant must be a reference")
            ref = self.reference(item, item_pointer)
            if ref.file is not None:
                raise self.fail(item_pointer, "union variants must be in the same file")
            names.append(ref.target)
        if len(set(names)) != len(names):
            raise self.fail(pointer + "/oneOf", "union variants must be different")
        return Union(tuple(names), discriminator)


def _is_count(value: object) -> bool:
    return (
        isinstance(value, int) and not isinstance(value, bool) and value >= 0 and value <= SAFE_MAX
    )


def pointer_unescape(part: str) -> str:
    return part.replace("~1", "/").replace("~0", "~")


def load_file(path: Path) -> SchemaFile:
    """Read one schema file. Its exact text is kept, because the generated code embeds it."""
    file = path.name
    expected_stem = file[: -len(SCHEMA_SUFFIX)]
    raw_text = path.read_text(encoding="utf-8")
    try:
        document = json.loads(
            raw_text, object_pairs_hook=_no_duplicates(file), parse_constant=_refuse_constant(file)
        )
    except json.JSONDecodeError as error:
        raise SchemaError(
            file, "", f"not valid JSON: {error.msg} at character {error.pos}"
        ) from error
    if not isinstance(document, dict):
        raise SchemaError(file, "", "the root must be an object")
    loader = _Loader(file)
    for key in document:
        if key not in ("$schema", "$id", "title", "description", "x-version", "$defs"):
            raise loader.fail(
                "/" + pointer_escape(key), f'root keyword "{key}" is outside the dialect'
            )
    if document.get("$schema") != SCHEMA_URI:
        raise loader.fail("/$schema", f"$schema must be {SCHEMA_URI}")
    if document.get("$id") != f"https://harness.invalid/schemas/{file}":
        raise loader.fail("/$id", f"$id must be https://harness.invalid/schemas/{file}")
    title = _text(document, "title", loader)
    description = _text(document, "description", loader)
    version = document.get("x-version")
    if not isinstance(version, str) or not SEMVER.match(version):
        raise loader.fail("/x-version", "x-version must be a semantic version such as 1.0.0")
    defs = document.get("$defs")
    if not isinstance(defs, dict) or not defs:
        raise loader.fail("/$defs", "$defs must be a non-empty object")
    entries: list[Definition] = []
    for name, body in defs.items():
        pointer = f"/$defs/{pointer_escape(name)}"
        if not NAME_PATTERN.match(name):
            raise loader.fail(pointer, "type names are PascalCase letters and digits")
        if (
            isinstance(body, dict)
            and "description" in body
            and not isinstance(body["description"], str)
        ):
            raise loader.fail(pointer + "/description", "description must be text")
        node = loader.node(body, pointer, name, allowed_inline=True, top=True)
        entries.append(Definition(name, file, node))
    entries.extend(loader.synthetic)
    return SchemaFile(
        name=expected_stem.replace("-", "_"),
        file=file,
        title=title,
        description=description,
        version=version,
        defs=tuple(entries),
        raw=raw_text,
    )


def _text(document: dict[str, Any], key: str, loader: _Loader) -> str:
    value = document.get(key)
    if not isinstance(value, str) or not value.strip():
        raise loader.fail("/" + key, f"{key} must be a non-empty text")
    return value


def _refuse_constant(file: str) -> Callable[[str], object]:
    def refuse(name: str) -> object:
        raise SchemaError(file, "", f"{name} is not a JSON number")

    return refuse


def _no_duplicates(file: str) -> Callable[[list[tuple[str, object]]], dict[str, object]]:
    def hook(pairs: list[tuple[str, object]]) -> dict[str, object]:
        result: dict[str, object] = {}
        for key, value in pairs:
            if key in result:
                raise SchemaError(file, "", f'duplicate key "{key}"')
            result[key] = value
        return result

    return hook


def load_schemas(directory: Path) -> tuple[SchemaFile, ...]:
    """Every `*.schema.json` in the folder, checked as one set (names and references across
    files)."""
    if not directory.is_dir():
        return ()
    schemas: list[SchemaFile] = []
    for path in sorted(directory.glob(f"*{SCHEMA_SUFFIX}")):
        schemas.append(load_file(path))
    check_set(tuple(schemas))
    return tuple(schemas)


def check_set(schemas: tuple[SchemaFile, ...]) -> None:
    """Names are unique across all files, references resolve, and no type depends on itself."""
    owner: dict[str, SchemaFile] = {}
    for schema in schemas:
        for definition in schema.defs:
            if definition.name in owner:
                raise SchemaError(
                    schema.file,
                    f"/$defs/{definition.name}",
                    f"type name is used twice (also in {owner[definition.name].file})",
                )
            owner[definition.name] = schema
    by_file = {schema.file: schema for schema in schemas}
    edges: dict[str, set[str]] = {}
    for schema in schemas:
        for definition in schema.defs:
            pointer = f"/$defs/{definition.name}"
            targets = set()
            for ref in _refs_of(definition.body):
                target_file = ref.file or schema.file
                if target_file not in by_file:
                    raise SchemaError(
                        schema.file, pointer, f'reference to unknown file "{target_file}"'
                    )
                if ref.target not in {d.name for d in by_file[target_file].defs}:
                    raise SchemaError(
                        schema.file,
                        pointer,
                        f'reference to unknown type "{ref.target}" in {target_file}',
                    )
                targets.add(ref.target)
            edges[definition.name] = targets
    _check_acyclic(edges, owner)


def _refs_of(node: Type) -> list[Ref]:
    if isinstance(node, Ref):
        return [node]
    if isinstance(node, Array):
        return _refs_of(node.items)
    if isinstance(node, Fields):
        return [ref for prop in node.properties for ref in _refs_of(prop.type)]
    if isinstance(node, MapOf):
        return _refs_of(node.value)
    if isinstance(node, Union):
        return [Ref(name) for name in node.variants]
    return []


def _check_acyclic(edges: dict[str, set[str]], owner: dict[str, SchemaFile]) -> None:
    state: dict[str, int] = {}

    def visit(name: str, trail: list[str]) -> None:
        if state.get(name) == 2:
            return
        if state.get(name) == 1:
            cycle = " -> ".join([*trail[trail.index(name) :], name])
            raise SchemaError(
                owner[name].file,
                f"/$defs/{name}",
                f"recursive types are not supported by the generators: {cycle}",
            )
        state[name] = 1
        for target in sorted(edges.get(name, ())):
            if target in edges:
                visit(target, [*trail, name])
        state[name] = 2

    for name in sorted(edges):
        visit(name, [])
