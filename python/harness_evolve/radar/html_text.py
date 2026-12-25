"""HTML becomes plain text. Nothing is run and nothing is loaded: tags, attributes and links are
dropped, and the text of scripts and styles is dropped with them. The words of a comment stay.

Whoever writes the page chooses how it is read, so every step here looks at each letter a few times
only, and no more than so much of one text is read at all."""

from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import Final

from harness_evolve.radar.limits import MAX_TEXT_CHARS

# Each of them begins a line, and what comes after it begins another one.
_BREAKS: Final = frozenset(
    {"p", "br", "hr", "div", "section", "article", "details", "summary", "blockquote", "pre"}
    | {"h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "dl", "dt", "dd"}
    | {"table", "tr", "th", "td"}
)
_BEGINS: Final = re.compile(r"<(script|style)\b[^>]{0,500}>", re.I)
_ENDS: Final = {name: re.compile(rf"</{name}[ \t]{{0,10}}>", re.I) for name in ("script", "style")}


class _Text(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._new_line(tag)

    def handle_endtag(self, tag: str) -> None:
        self._new_line(tag)

    def _new_line(self, tag: str) -> None:
        if tag in _BREAKS and self._parts and not self._parts[-1].endswith("\n"):
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        self._parts.append(data)

    def handle_comment(self, data: str) -> None:
        self._parts.append(f" {data.strip()} ")

    def text(self) -> str:
        return "".join(self._parts)


def html_to_text(markup: str) -> str:
    """The text of an HTML fragment. Tags are removed, entities are decoded, nothing is executed."""
    parser = _Text()
    parser.feed(_without_programs(markup[:MAX_TEXT_CHARS]))
    parser.close()
    return parser.text().strip()


def _without_programs(markup: str) -> str:
    """Only a script with an end goes. After one without an end the rest would be gone, silently."""
    parts, at = [], 0
    endless: set[str] = set()
    while (begins := _BEGINS.search(markup, at)) is not None:
        name = begins.group(1).lower()
        ends = None if name in endless else _ENDS[name].search(markup, begins.end())
        if ends is None:
            endless.add(name)
            parts.append(markup[at : begins.end()])
            at = begins.end()
        else:
            parts += [markup[at : begins.start()], " "]
            at = ends.end()
    return "".join([*parts, markup[at:]])
