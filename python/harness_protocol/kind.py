"""What a Python value is in JSON, and the place of a value inside the checked value (ADR 0001)."""

from __future__ import annotations

import math
from typing import Literal

JsonKind = Literal["null", "boolean", "number", "string", "array", "object"]

# One place on the way down: the place above it and one key or index. None is the whole value.
# The pointer text is made only for an error: made for every value, a long key would be copied once
# for each item below it, and a small input could keep the caller busy.
Place = tuple["Place", str | int] | None


def pointer(place: Place) -> str:
    """The JSON pointer of a place (RFC 6901). `~` and `/` inside a key are escaped."""
    steps: list[str] = []
    while place is not None:
        place, step = place
        steps.append(str(step).replace("~", "~0").replace("/", "~1"))
    return "".join(f"/{step}" for step in reversed(steps))


def kind_of(value: object) -> JsonKind | None:
    """The JSON kind of a value, or None when JSON cannot hold it: NaN, Infinity, a number larger
    than a double, a key that is not text, and every other class, such as tuple or datetime."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number" if _is_finite(value) else None
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return "object"
    return None


def _is_finite(number: int | float) -> bool:
    try:
        return math.isfinite(number)
    except OverflowError:
        return False


def is_well_formed(value: object) -> bool:
    """False when the text, or a key of the object, holds half a surrogate pair. Such text has no
    UTF-8 form."""
    if isinstance(value, str):
        return _encodes(value)
    return not isinstance(value, dict) or all(_encodes(key) for key in value)


def _encodes(text: str) -> bool:
    if text.isascii():
        return True
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True
