"""JSON release lists. A list of objects, or an object with `releases`, `items` or `entries`,
is read. Any other shape is refused: the reader never guesses what a field means (plan
§10.2)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final

from harness_evolve.radar.decode import text_of
from harness_evolve.radar.item import Item, Parsed, check_size, refuse, version_of
from harness_evolve.radar.limits import MAX_ITEMS

_LISTS: Final = ("releases", "items", "entries")


def parse_json(body: bytes, base: str) -> Parsed:
    """The items of a JSON release list. `base` is the address of the feed."""
    check_size(body)
    text = text_of(body)
    try:
        data: Any = json.loads(text, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        raise refuse("ERR_FEED_DAMAGED", "the JSON is damaged, so no item is read") from None
    rows = _rows_of(data)
    items = tuple(_item(row, base) for row in rows[:MAX_ITEMS])
    return Parsed(items=items, dropped=max(0, len(rows) - MAX_ITEMS))


def _no_constant(name: str) -> Any:
    raise ValueError(f"{name} is not a number of JSON")


def _rows_of(data: Any) -> list[Mapping[str, Any]]:
    rows: Any = data
    if isinstance(data, Mapping):
        rows = next((data[key] for key in _LISTS if key in data), None)
    if not isinstance(rows, list) or not all(isinstance(row, Mapping) for row in rows):
        raise refuse("ERR_FEED_SHAPE", "the JSON is no release list that the reader knows")
    return list(rows)


def _item(row: Mapping[str, Any], base: str) -> Item:
    title = _field(row, "title")
    body = _field(row, "body")
    version = _field(row, "version")
    link = _field(row, "link")
    published = _field(row, "date")
    license_value = _field(row, "license")
    return Item(
        version=version_of(version) or version_of(title) if version or title else None,
        title=title,
        link=link or None,
        published=published or None,
        body=body,
        statements=(license_value,) if license_value else (),
    )


def _field(row: Mapping[str, Any], name: str) -> str:
    """A text field; an absent one is empty. Any other type is a shape that is not known."""
    value = row.get(name, "")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise refuse("ERR_FEED_SHAPE", f"the field {name} is not text")
    return value.strip()
