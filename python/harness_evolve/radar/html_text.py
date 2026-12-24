"""HTML becomes plain text. Nothing is run and nothing is loaded: tags, attributes and links are
dropped, and the text of scripts and styles is dropped with them. The words of a comment stay."""

from __future__ import annotations

from html.parser import HTMLParser
from typing import Final

_SKIPPED: Final = frozenset({"script", "style"})
_BREAKS: Final = frozenset({"p", "br", "li", "div", "h1", "h2", "h3", "h4", "tr"})


class _Text(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skipping = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIPPED:
            self._skipping += 1
        elif tag in _BREAKS:
            self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIPPED and self._skipping:
            self._skipping -= 1

    def handle_data(self, data: str) -> None:
        if not self._skipping:
            self._parts.append(data)

    def handle_comment(self, data: str) -> None:
        if not self._skipping:
            self._parts.append(f" {data.strip()} ")

    def text(self) -> str:
        return "".join(self._parts)


def html_to_text(markup: str) -> str:
    """The text of an HTML fragment. Tags are removed, entities are decoded, nothing is executed."""
    parser = _Text()
    parser.feed(markup)
    parser.close()
    return parser.text().strip()
