"""Atom and RSS 2.0 items. The parser gets text and never bytes, so a document cannot choose an
encoding that hides something from it, and a DOCTYPE ends the read where it stands: no entity is
declared, expanded or loaded (plan §10.2)."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from collections.abc import Callable, Sequence
from typing import Any, Final
from xml.parsers import expat

from harness_evolve.radar.decode import text_of
from harness_evolve.radar.html_text import html_to_text
from harness_evolve.radar.item import Item, Parsed, check_size, refuse, statements_of, version_of
from harness_evolve.radar.limits import MAX_DEPTH, MAX_ITEMS

ATOM: Final = "{http://www.w3.org/2005/Atom}"


def parse_xml(body: bytes, base: str) -> Parsed:
    """The items of an Atom or RSS 2.0 document. `base` is the address of the feed."""
    check_size(body)
    root = _tree(text_of(body))
    if root.tag == ATOM + "feed":
        return _collect(root.findall(ATOM + "entry"), _atom_item)
    if root.tag == "rss" and root.find("./channel") is not None:
        return _collect(root.findall("./channel/item"), _rss_item)
    raise refuse("ERR_FEED_SHAPE", "the document is neither an Atom nor an RSS 2.0 feed")


def _tree(text: str) -> ET.Element:
    builder = ET.TreeBuilder()
    depth = 0

    def begin(name: str, attributes: dict[str, str]) -> None:
        nonlocal depth
        depth += 1
        if depth > MAX_DEPTH:
            raise refuse("ERR_FEED_SHAPE", "the document has too many levels")
        builder.start(_named(name), {_named(key): value for key, value in attributes.items()})

    def end(name: str) -> None:
        nonlocal depth
        depth -= 1
        builder.end(_named(name))

    def declared(*_: Any) -> None:
        raise refuse("ERR_FEED_DTD", "a document with a DOCTYPE or entities is not read")

    parser = expat.ParserCreate(namespace_separator="}")
    parser.buffer_text = True
    parser.StartElementHandler = begin
    parser.EndElementHandler = end
    parser.CharacterDataHandler = builder.data
    parser.StartDoctypeDeclHandler = declared
    parser.EntityDeclHandler = declared
    try:
        parser.Parse(text, True)
        return builder.close()
    except (expat.ExpatError, AssertionError, ValueError):
        raise refuse("ERR_FEED_DAMAGED", "the XML is damaged, so no item is read") from None


def _named(name: str) -> str:
    return "{" + name if "}" in name else name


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
    # GitHub writes the tag at the end of the ID: `tag:github.com,2008:Repository/9/rust-v0.9.0`.
    tag = _text(entry.find(ATOM + "id")).rpartition("/")[2]
    return Item(
        version=version_of(title) or version_of(tag),
        title=title,
        link=link,
        published=published or None,
        body=body,
        statements=statements_of(body),
        tag=tag,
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
