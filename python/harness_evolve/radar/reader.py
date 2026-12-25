"""Reads one feed: the address is checked before each connection, redirects stay on the listed
hosts, and the answer is either parsed items, an unchanged answer (304), or a refusal with a
code (plan §10.2, §16.3). The ETag that the feed sent is given back, so that the next read
can send it."""

from __future__ import annotations

import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final
from urllib.parse import urljoin

from harness_evolve.radar.address import HostPolicy, address_of
from harness_evolve.radar.http import Transport
from harness_evolve.radar.item import Parsed, refuse
from harness_evolve.radar.limits import MAX_BODY_BYTES, MAX_REDIRECTS, READ_DEADLINE_S
from harness_evolve.radar.parse_json import parse_json
from harness_evolve.radar.parse_markdown import parse_markdown
from harness_evolve.radar.parse_xml import parse_xml
from harness_evolve.radar.sources import CLIENT_NAME, Feed

_REDIRECTS: Final = frozenset({301, 302, 303, 307, 308})
# Only a mark of this form is kept and sent back (RFC 9110). It is text from outside like the rest.
_ETAG: Final = re.compile(r'(?:W/)?"[!#-~]{0,200}"')
_PARSERS: Final = {
    "atom": parse_xml,
    "rss": parse_xml,
    "json": parse_json,
    "markdown": parse_markdown,
}


@dataclass(frozen=True, slots=True)
class ReadResult:
    """`parsed` is None when the feed said that nothing changed (304)."""

    feed_id: str
    parsed: Parsed | None
    etag: str | None
    url: str


def read_feed(
    feed: Feed,
    transport: Transport,
    policy: HostPolicy,
    *,
    etag: str | None = None,
    deadline_s: float = READ_DEADLINE_S,
) -> ReadResult:
    """One read of a feed. Raises EvolveFailure with a code when the feed is refused."""
    etag = _mark(etag)
    status, body, new_etag, url = _fetch(feed.url, transport, policy, etag, deadline_s)
    if status == 304:
        return ReadResult(feed.feed_id, None, etag, url)
    parse = _PARSERS.get(feed.kind)
    if parse is None:
        raise refuse("ERR_FEED_KIND", f"the kind {feed.kind} of a feed is not known")
    return ReadResult(feed.feed_id, parse(body, feed.url), new_etag, url)


def _fetch(
    address: str,
    transport: Transport,
    policy: HostPolicy,
    etag: str | None,
    deadline_s: float,
) -> tuple[int, bytes, str | None, str]:
    ends = time.monotonic() + deadline_s
    url = address
    for _ in range(MAX_REDIRECTS + 1):
        reply = transport.get(
            address_of(url, policy),
            _request_headers(etag),
            deadline_s=max(0.001, ends - time.monotonic()),
            max_bytes=MAX_BODY_BYTES,
        )
        if reply.status in _REDIRECTS:
            location = reply.headers.get("location")
            if not location:
                raise refuse("ERR_FEED_STATUS", "a redirect names no address")
            url = _joined(url, location)
            continue
        if len(reply.body) > MAX_BODY_BYTES:
            raise refuse("ERR_FEED_TOO_LARGE", "the feed is larger than the size limit")
        if reply.status == 304 and etag is not None:
            return 304, b"", etag, url
        if reply.status != 200:
            raise refuse("ERR_FEED_STATUS", f"the feed answered with status {reply.status}")
        return 200, reply.body, _mark(reply.headers.get("etag")), url
    raise refuse("ERR_FEED_REDIRECTS", "the feed redirects more times than the limit")


def _joined(url: str, location: str) -> str:
    try:
        return urljoin(url, location)
    except ValueError:
        raise refuse("ERR_FEED_ADDRESS", "a redirect names an address nobody can read") from None


def _mark(etag: str | None) -> str | None:
    return etag if etag is not None and _ETAG.fullmatch(etag) else None


def _request_headers(etag: str | None) -> Mapping[str, str]:
    """The only headers of a read: the generic client name, no compression and the ETag."""
    headers = {"User-Agent": CLIENT_NAME, "Accept-Encoding": "identity"}
    if etag is not None:
        headers["If-None-Match"] = etag
    return headers
