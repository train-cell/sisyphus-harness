"""Markdown changelogs. Each heading that names a version is one item; its text runs to the
next such heading. The HTML inside is text (plan §10.2). The link of an item is the address
of the feed with the version after a `#`, so it stays on the feed's own host."""

from __future__ import annotations

import re
from typing import Final

from harness_evolve.radar.decode import text_of
from harness_evolve.radar.html_text import html_to_text
from harness_evolve.radar.item import Item, Parsed, check_size, statements_of, version_of
from harness_evolve.radar.limits import MAX_ITEMS

_HEADING: Final = re.compile(r"^#{1,3}[ \t]+(.+?)[ \t]*$", re.M)
_DATE: Final = re.compile(r"(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)")


def parse_markdown(body: bytes, base: str) -> Parsed:
    """The items of a Markdown changelog. `base` is the address of the feed."""
    check_size(body)
    plain = html_to_text(text_of(body))
    headings = list(_HEADING.finditer(plain))
    items: list[Item] = []
    for index, heading in enumerate(headings):
        version = version_of(heading.group(1))
        if version is None:
            continue
        end = headings[index + 1].start() if index + 1 < len(headings) else len(plain)
        section = plain[heading.end() : end].strip()
        date = _DATE.search(heading.group(1))
        items.append(
            Item(
                version=version,
                title=heading.group(1),
                link=f"{base}#{version}",
                published=date.group(1) if date else None,
                body=section,
                statements=statements_of(section),
            )
        )
    return Parsed(items=tuple(items[:MAX_ITEMS]), dropped=max(0, len(items) - MAX_ITEMS))
