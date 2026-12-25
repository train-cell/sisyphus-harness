"""Reads the JSON of a schema file and refuses what `json.loads` accepts silently: a key that
appears twice, NaN, and a number that is larger than a double."""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from pathlib import Path
from typing import Any

from harness_dev.codegen_types import SchemaError


def read_object(path: Path) -> tuple[str, dict[str, Any]]:
    """The exact text of the file and its JSON object."""
    file = path.name
    raw_text = path.read_text(encoding="utf-8")
    try:
        document = json.loads(
            raw_text,
            object_pairs_hook=_no_duplicates(file),
            parse_constant=_refuse_constant(file),
            parse_float=_finite(file, float),
            parse_int=_finite(file, int),
        )
    except json.JSONDecodeError as error:
        raise SchemaError(
            file, "", f"not valid JSON: {error.msg} at character {error.pos}"
        ) from error
    if not isinstance(document, dict):
        raise SchemaError(file, "", "the root must be an object")
    return raw_text, document


def _refuse_constant(file: str) -> Callable[[str], object]:
    def refuse(name: str) -> object:
        raise SchemaError(file, "", f"{name} is not a JSON number")

    return refuse


def _finite[N: (int, float)](file: str, read: Callable[[str], N]) -> Callable[[str], N]:
    """Reads a number and refuses one that is larger than a double, such as 1e400."""

    def number(text: str) -> N:
        if math.isinf(float(text)):
            raise SchemaError(file, "", f"{text[:20]}… is larger than a double")
        return read(text)

    return number


def _no_duplicates(file: str) -> Callable[[list[tuple[str, object]]], dict[str, object]]:
    def hook(pairs: list[tuple[str, object]]) -> dict[str, object]:
        result: dict[str, object] = {}
        for key, value in pairs:
            if key in result:
                raise SchemaError(file, "", f'duplicate key "{key}"')
            result[key] = value
        return result

    return hook
