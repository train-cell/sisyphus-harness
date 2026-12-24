"""The Atom and RSS readers: what an item keeps, and what is refused before any text is read."""

from __future__ import annotations

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.limits import MAX_ITEMS
from harness_evolve.radar.parse_xml import parse_xml
from tests.harness_evolve.radar.radar_support import sample

BASE = "https://feed.example.com"


def test_atom_items_keep_link_version_and_date() -> None:
    parsed = parse_xml(sample("atom.synthetic.xml", BASE), BASE)
    assert parsed.dropped == 0
    first, second = parsed.items
    assert first.version == "2.1.0"
    assert first.link == "https://feed.example.com/notes/2.1.0"
    assert first.published == "2026-12-20T10:00:00Z"
    assert "hook events" in first.body
    assert "Νέα εργαλεία" in first.body
    assert second.version == "2.0.9"
    assert second.published == "2026-12-01T08:30:00Z"


def test_rss_items_keep_link_version_and_date() -> None:
    parsed = parse_xml(sample("rss.synthetic.xml", BASE), BASE)
    (item,) = parsed.items
    assert item.version == "1.4.0"
    assert item.link == "https://feed.example.com/notes/1.4.0"
    assert item.published == "Wed, 16 Dec 2026 09:00:00 +0000"
    # The HTML of the description becomes text: no tag is left, and the Greek stays.
    assert "<p>" not in item.body
    assert "Agents keep memory" in item.body
    assert "ελληνικά" in item.body


def test_a_doctype_with_entities_is_refused_before_parsing() -> None:
    # A billion laughs: nested entities that would grow to gigabytes if they were expanded.
    laughs = (
        b'<?xml version="1.0"?>\n'
        b"<!DOCTYPE feed [\n"
        b'<!ENTITY a "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">\n'
        b'<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">\n'
        b"]>\n"
        b'<feed xmlns="http://www.w3.org/2005/Atom"><title>&b;</title></feed>'
    )
    with pytest.raises(EvolveFailure) as refused:
        parse_xml(laughs, BASE)
    assert refused.value.code == "ERR_FEED_DTD"


def test_an_external_entity_is_never_loaded() -> None:
    # The entity names a file of this computer. It must not be read, and the feed is refused.
    outside = (
        b'<?xml version="1.0"?>\n'
        b'<!DOCTYPE feed SYSTEM "file:///etc/hosts">\n'
        b'<feed xmlns="http://www.w3.org/2005/Atom"><title>&xxe;</title></feed>'
    )
    with pytest.raises(EvolveFailure) as refused:
        parse_xml(outside, BASE)
    assert refused.value.code == "ERR_FEED_DTD"
    # Without a DTD the same reference is an undefined entity, which is a damaged feed.
    undefined = b'<feed xmlns="http://www.w3.org/2005/Atom"><title>&xxe;</title></feed>'
    with pytest.raises(EvolveFailure) as damaged:
        parse_xml(undefined, BASE)
    assert damaged.value.code == "ERR_FEED_DAMAGED"


def test_damaged_xml_is_refused_and_gives_no_items() -> None:
    broken = b'<rss version="2.0"><channel><item><title>open and never closed</channel>'
    with pytest.raises(EvolveFailure) as refused:
        parse_xml(broken, BASE)
    assert refused.value.code == "ERR_FEED_DAMAGED"


def test_a_document_that_is_no_feed_is_refused() -> None:
    page = b"<html><body><p>a web page, not a feed</p></body></html>"
    with pytest.raises(EvolveFailure) as refused:
        parse_xml(page, BASE)
    assert refused.value.code == "ERR_FEED_SHAPE"


def test_more_items_than_the_count_limit_keep_only_the_limit() -> None:
    entries = "".join(
        f"<item><title>v1.{number}.0</title><link>{BASE}/n/{number}</link></item>"
        for number in range(MAX_ITEMS + 50)
    )
    body = f'<rss version="2.0"><channel>{entries}</channel></rss>'.encode()
    parsed = parse_xml(body, BASE)
    assert len(parsed.items) == MAX_ITEMS
    assert parsed.dropped == 50
