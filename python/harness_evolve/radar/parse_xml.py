"""Atom and RSS 2.0 items. A document with a DOCTYPE is refused before the parser sees it, so no
entity is declared, expanded or loaded (plan §10.2)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from collections.abc import Callable, Sequence
from typing import Final

from harness_evolve.radar.html_text import html_to_text
from harness_evolve.radar.item import Item, Parsed, check_size, refuse, statements_of, version_of
from harness_evolve.radar.limits import MAX_ITEMS

ATOM: Final = "{http://www.w3.org/2005/Atom}"


def parse_xml(body: bytes, base: str) -> Parsed:
    """The items of an Atom or RSS 2.0 document. `base` is the address of the feed."""
    check_size(body)
    lowered = body.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        raise refuse("ERR_FEED_DTD", "a document with a DOCTYPE or entities is not read")
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        raise refuse("ERR_FEED_DAMAGED", "the XML is damaged, so no item is read") from None
    if root.tag == ATOM + "feed":
        return _collect(root.findall(ATOM + "entry"), _atom_item)
    if root.tag == "rss" and root.find("./channel") is not None:
        return _collect(root.findall("./channel/item"), _rss_item)
    raise refuse("ERR_FEED_SHAPE", "the document is neither an Atom nor an RSS 2.0 feed")


def _collect(elements: Sequence[ET.Element], make: Callable[[ET.Element], Item]) -> Parsed:
    items = tuple(make(element) for element in elements[:MAX_ITEMS])
    return Parsed(items=items, dropped=max(0, len(elements) - MAX_ITEMS))


def _text(element: ET.Element | None) -> str:
    if element is None:
        return ""
    return "".join(element.itertext()).strip()


def _atom_item(entry: ET.Element) -> Item:
    title = _text(entry.find(ATOM + "title"))
    link = None
    for candidate in entry.findall(ATOM + "link"):
        if candidate.get("rel", "alternate") == "alternate" and candidate.get("href"):
            link = candidate.get("href")
            break
    published = _text(entry.find(ATOM + "published")) or _text(entry.find(ATOM + "updated"))
    raw = _text(entry.find(ATOM + "summary")) or _text(entry.find(ATOM + "content"))
    body = html_to_text(raw)
    ident = _text(entry.find(ATOM + "id"))
    return Item(
        version=version_of(title) or version_of(ident),
        title=title,
        link=link,
        published=published or None,
        body=body,
        statements=statements_of(body),
    )


def _rss_item(entry: ET.Element) -> Item:
    title = _text(entry.find("title"))
    body = html_to_text(_text(entry.find("description")))
    return Item(
        version=version_of(title),
        title=title,
        link=_text(entry.find("link")) or None,
        published=_text(entry.find("pubDate")) or None,
        body=body,
        statements=statements_of(body),
    )
