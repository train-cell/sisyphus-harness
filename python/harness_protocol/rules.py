"""Small rules that the generated models and the validator share: time, uniqueness and nulls."""

from __future__ import annotations

from collections.abc import Callable, Sequence

import pydantic as pd

from harness_protocol.canonical import canonical_json

SAFE_MAX = 2**53 - 1
_DIGITS = frozenset("0123456789")


def _digits(text: str) -> bool:
    return bool(text) and all(char in _DIGITS for char in text)


def is_date_time(text: str) -> bool:
    """UTC only: YYYY-MM-DDTHH:MM:SS, optional fraction of 1 to 9 digits, then Z. The date must
    exist."""
    if not text.endswith("Z"):
        return False
    body = text[:-1]
    head, rest = body[:19], body[19:]
    if len(head) != 19 or head[4] != "-" or head[7] != "-" or head[10] != "T":
        return False
    if head[13] != ":" or head[16] != ":":
        return False
    parts = (head[0:4], head[5:7], head[8:10], head[11:13], head[14:16], head[17:19])
    if not all(_digits(part) for part in parts):
        return False
    if rest and (rest[0] != "." or not 1 <= len(rest) - 1 <= 9 or not _digits(rest[1:])):
        return False
    year, month, day = int(parts[0]), int(parts[1]), int(parts[2])
    hour, minute, second = int(parts[3]), int(parts[4]), int(parts[5])
    if not 1 <= month <= 12 or not 1 <= day <= days_in_month(year, month):
        return False
    return hour <= 23 and minute <= 59 and second <= 59


def days_in_month(year: int, month: int) -> int:
    if month == 2:
        leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
        return 29 if leap else 28
    return 30 if month in (4, 6, 9, 11) else 31


def check_date_time(value: str) -> str:
    """Pydantic validator. Raises ValueError, which pydantic turns into a validation error."""
    if not is_date_time(value):
        raise ValueError("not a UTC date-time")
    return value


def exact_type(kind: type) -> Callable[[object], object]:
    """Pydantic validator for a fixed value. `Literal[True]` alone accepts 1, because 1 == True."""

    def check(value: object) -> object:
        if type(value) is not kind:
            raise ValueError(f"not of type {kind.__name__}")
        return value

    return check


def deep_equal(left: object, right: object) -> bool:
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if _is_number(left) and _is_number(right):
        return float(left) == float(right)  # type: ignore[arg-type]
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(
            deep_equal(a, b) for a, b in zip(left, right, strict=True)
        )
    if isinstance(left, dict) and isinstance(right, dict):
        return set(left) == set(right) and all(deep_equal(left[key], right[key]) for key in left)
    return type(left) is type(right) and left == right


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def first_repeated(items: Sequence[object]) -> int | None:
    """The place of the first item that is equal to an earlier one. Two JSON values are equal
    exactly when their canonical texts are, so a set finds a repetition in one pass."""
    seen: set[str] = set()
    for index, item in enumerate(items):
        text = canonical_json(item)
        if text in seen:
            return index
        seen.add(text)
    return None


def check_unique(items: list[object]) -> list[object]:
    """Pydantic validator for uniqueItems: the same item twice is refused (deep comparison)."""
    index = first_repeated([_plain(item) for item in items])
    if index is not None:
        raise ValueError(f"item {index} repeats an earlier item")
    return items


def _plain(item: object) -> object:
    """The JSON of an item that pydantic has already built."""
    return item.model_dump(mode="json", by_alias=True) if isinstance(item, pd.BaseModel) else item


def reject_nulls(data: object, names: Sequence[str]) -> object:
    """Optional fields that do not accept null: `null` is refused, a missing key is fine."""
    if isinstance(data, dict):
        for name in names:
            if name in data and data[name] is None:
                raise ValueError(f"{name} must not be null; leave it out instead")
    return data
