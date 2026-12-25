"""Pages that are made to be slow to read. The deadline of the reader ends with the last byte, so
what comes after it has to take a time that grows with the size of the page, and not with its
square."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Final

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.item import Parsed
from harness_evolve.radar.parse_json import parse_json
from harness_evolve.radar.parse_markdown import parse_markdown
from harness_evolve.radar.parse_xml import parse_xml

SIZE: Final = 1_500_000
# A linear reader needs one or two seconds for it, and a quadratic one some hours.
MOST_S: Final = 60.0
FEED = "https://feed.example.com/feed"
PIECES = {
    "open blocks of code": "```a\n",
    "open lines of code": "`a ",
    "many ticks": "`",
    "open scripts": "<script>",
    "half scripts": "<script ",
    "open comments": "<!-- ",
    "half declarations": "<![",
    "half tags": "<a ",
    "empty lines": "\n",
    "spaces": " ",
    "licences": "license: ",
    "licences and spaces": "license:                                  ",
    "headings": "## 1.2.3\n",
    "headings without a version": "## a\n",
    "one long number": "1",
    "numbers": "1.2.3-a ",
    "half updates": '<Update label="',
    "bold": "**a",
    "entities": "&amp",
    "months": "December ",
}


def _markdown(text: str) -> Parsed:
    return parse_markdown(f"## 2.0.0\n{text}\n## 1.0.0\nold\n".encode(), FEED)


def _in_a_heading(text: str) -> Parsed:
    return parse_markdown(f"## 2.0.0 {text}\n## 1.0.0\nold\n".encode(), FEED)


def _xml(text: str) -> Parsed:
    inside = f"<title>v2.0.0</title><description><![CDATA[{text}]]></description>"
    page = f'<rss version="2.0"><channel><item>{inside}</item></channel></rss>'
    return parse_xml(page.encode(), FEED)


def _json(text: str) -> Parsed:
    line = text.replace("\n", "\\n").replace('"', "'")
    return parse_json(f'[{{"version": "2.0.0", "title": "a", "body": "{line}"}}]'.encode(), FEED)


@pytest.mark.parametrize("name", PIECES)
def test_no_page_is_slower_than_its_size(name: str) -> None:
    text = PIECES[name] * (SIZE // len(PIECES[name]))
    readers: tuple[Callable[[str], Parsed], ...] = (_markdown, _in_a_heading, _xml, _json)
    for read in readers:
        started = time.monotonic()
        try:
            newest = read(text).items[0].version
        except EvolveFailure as refused:
            newest = refused.code
        took = time.monotonic() - started
        assert took < MOST_S, (read.__name__, took)
        assert newest in ("2.0.0", "ERR_FEED_DAMAGED"), (read.__name__, newest)
