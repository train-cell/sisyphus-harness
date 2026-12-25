"""Markdown changelogs. Each line that begins with a version begins an item (plan §10.2). Three
forms are known: a heading (`## 2.1.0 - 2026-12-20`), an `<Update>` of a documentation site
(`<Update label="2.1.0" description="December 20, 2026">`), and a bold line. The text of an item
runs to the next one and has its own sections in it: only `</Update>`, or a heading as large as the
one of the version, ends it earlier. A line such as `### Opus 4.5 is here` is one of its sections.
The link of an item is the address of the feed with the version after a `#`, so it stays on the
feed's own host."""

from __future__ import annotations

import re
from bisect import bisect_right
from typing import Final

from harness_evolve.radar.dates import date_in
from harness_evolve.radar.decode import text_of
from harness_evolve.radar.html_text import html_to_text
from harness_evolve.radar.item import Item, Parsed, check_size, refuse, statements_of, version_of
from harness_evolve.radar.limits import MAX_ITEMS, MAX_TEXT_CHARS

_BEGINS: Final = re.compile(
    r"^(?:(?P<size>#{1,3})[ \t]+(?P<heading>[^\n]+)"
    r"|<Update\b(?P<update>[^>\n]*)>"
    r"|(?P<end></Update>)"
    r"|\*\*(?P<bold>[^*\n]+)\*\*)[ \t]*$",
    re.M,
)
# What stands before the number of a version, when the line is about nothing else.
_FIRST: Final = re.compile(r"\W{0,3}(?:(?:version|release|έκδοση)\s{1,3})?v?\d", re.I)
# A heading of this size ends the text of a version that stands in a bold line.
_ABOVE_BOLD: Final = 2
_VALUE: Final = re.compile(r'\b(?:label|description)="([^"]{0,200})"')
# A line that begins or ends a block of code. What stands in it is text, whatever it looks like.
_FENCE: Final = re.compile(r"^(`{3,9}|~{3,9})[^\n]*$", re.M)
# Words of code in a line.
_WORDS: Final = re.compile(r"(?<!`)(`{1,3})(?!`)[^\n]{1,300}?(?<!`)\1(?!`)")
_MOST_IN_A_LINE: Final = 400


def parse_markdown(body: bytes, base: str) -> Parsed:
    """The items of a Markdown changelog. `base` is the address of the feed."""
    check_size(body)
    text = text_of(body)
    code = _blocks(text)
    begins = [(found, _told(found)) for found in _BEGINS.finditer(text)]
    # What looks like a version inside of a block of code is an example.
    begins = [one for one in begins if not _is_in(one[0].start(), code)]
    named = [at for at, (_, told) in enumerate(begins) if _names_version(told)]
    if not named:
        raise refuse("ERR_FEED_SHAPE", "the page names no version in a form that is known")
    items = []
    for at, after in zip(named[:MAX_ITEMS], [*named[1:], len(begins)], strict=False):
        found, told = begins[at]
        # All that stands between this version and the next one.
        between = (one for one, _ in begins[at + 1 : after] if _ends(found, one))
        last = next(between, begins[after][0] if after < len(begins) else None)
        end = len(text) if last is None else last.start()
        section = _plain(text[found.end() : min(end, found.end() + MAX_TEXT_CHARS)])
        version = version_of(told)
        items.append(
            Item(
                version=version,
                title=told,
                link=f"{base}#{version}",
                published=date_in(told) or date_in(section.partition("\n")[0]),
                body=section,
                statements=statements_of(section),
            )
        )
    return Parsed(items=tuple(items), dropped=len(named) - len(items))


def _names_version(told: str) -> bool:
    return _FIRST.match(told) is not None and version_of(told) is not None


def _ends(version: re.Match[str], line: re.Match[str]) -> bool:
    """Whether this line, which names no version, ends the text of the version."""
    if version["update"] is not None:
        return line["end"] is not None
    size = _ABOVE_BOLD if version["size"] is None else len(version["size"])
    return line["size"] is not None and len(line["size"]) <= size


def _told(found: re.Match[str]) -> str:
    if found["end"] is not None:
        return ""
    if found["update"] is not None:
        return " - ".join(_VALUE.findall(found["update"][:_MOST_IN_A_LINE]))
    return (found["heading"] or found["bold"])[:_MOST_IN_A_LINE].strip()


def _blocks(text: str) -> list[tuple[int, int]]:
    """Where the blocks of code stand. One without an end is no block."""
    found: list[tuple[int, int]] = []
    # The first line of an open block, for each kind of mark.
    begins: re.Match[str] | None = None
    for line in _FENCE.finditer(text):
        if begins is None:
            begins = line
        elif line.group().rstrip() == begins.group(1):
            found.append((begins.start(), line.end()))
            begins = None
    return found


def _is_in(place: int, blocks: list[tuple[int, int]]) -> bool:
    at = bisect_right(blocks, place, key=lambda block: block[0]) - 1
    return at >= 0 and place < blocks[at][1]


def _plain(markup: str) -> str:
    """The text without its HTML. Code keeps every sign."""
    code = _blocks(markup)
    words = (found.span() for found in _WORDS.finditer(markup))
    code += [one for one in words if not _is_in(one[0], code)]
    parts, end = [], 0
    for begins, ends in sorted(code):
        parts += [_between(markup[end:begins]), markup[begins:ends]]
        end = ends
    parts.append(_between(markup[end:]))
    return "".join(parts).replace("\0", "").strip()


def _between(markup: str) -> str:
    # The two signs keep the spaces at both ends.
    return html_to_text(f"\0{markup}\0")
