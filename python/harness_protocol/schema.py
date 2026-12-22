"""The schema texts embedded by the generator, read once into a table of type definitions."""

from __future__ import annotations

from functools import cache
from typing import Any

from harness_protocol.contracts_generated import SCHEMA_FILES
from harness_protocol.reader import parse_strict

# Schema nodes are trusted data that the generator embedded, so they are typed loosely.
JsonObject = dict[str, Any]
MAX_SCHEMA_BYTES = 1 << 24


@cache
def definitions() -> dict[str, JsonObject]:
    """Every `$defs` entry of every file. Type names are unique, so a reference needs only its
    name."""
    table: dict[str, JsonObject] = {}
    for text in SCHEMA_FILES.values():
        document = parse_strict(text, MAX_SCHEMA_BYTES)
        if not isinstance(document, dict) or not isinstance(document.get("$defs"), dict):
            raise TypeError("an embedded schema has no $defs")
        defs = document["$defs"]
        if not isinstance(defs, dict):
            raise TypeError("an embedded schema has no $defs")
        for name, node in defs.items():
            if not isinstance(node, dict):
                raise TypeError(f"{name} is not a schema object")
            table[name] = node
    return table
