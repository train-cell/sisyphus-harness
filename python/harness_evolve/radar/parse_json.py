"""JSON release lists. A list of objects, or an object with `releases`, `items` or `entries`,
is read. Any other shape is refused: the reader never guesses what a field means (plan
§10.2). The text of a release may stand in `body`, `summary` or `description`, and its address in
`url` or `link`, also as one that is relative to the feed. When there are both, `url` is the place
of the release, and `link` leads to an article about it, maybe on another site."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final
from urllib.parse import urljoin

from harness_evolve.radar.decode import text_of
from harness_evolve.radar.item import Item, Parsed, check_size, refuse, version_of
from harness_evolve.radar.limits import MAX_ITEMS, MAX_TEXT_CHARS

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
    version = _field(row, "version")
    title = _field(row, "title") or f"{_field(row, 'product')} {version}".strip()
    licence = _field(row, "license")
    return Item(
        version=version_of(version) or version_of(title),
        title=title,
        link=_joined(base, _field(row, "url") or _field(row, "link")),
        published=_field(row, "date") or None,
        body="\n".join(dict.fromkeys(filter(None, (_field(row, one) for one in _TEXTS))))[
            :MAX_TEXT_CHARS
        ],
        statements=(licence,) if licence else (),
        tag=version,
    )


_TEXTS: Final = ("body", "summary", "description")


def _joined(base: str, link: str) -> str | None:
    try:
        return urljoin(base, link) if link else None
    except ValueError:
        # intentionally ignored: an address that cannot be read is no source, and the rules say so.
        return None


def _field(row: Mapping[str, Any], name: str) -> str:
    """A text field; an absent one is empty. Any other type is a shape that is not known."""
    value = row.get(name, "")
    if value is None:
        return ""
    if not isinstance(value, str):
        raise refuse("ERR_FEED_SHAPE", f"the field {name} is not text")
    # Half of a pair of UTF-16 is allowed in JSON and is no sign: nobody could write it down.
    return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace").strip()
