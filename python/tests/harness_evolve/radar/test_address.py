"""One address is taken apart once, and the check and the connection use the same parts (plan
§16.3). Two readings of the same text would let an address pass for one host and connect to another.
"""

from __future__ import annotations

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import MOST_LETTERS, HostPolicy, address_of
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.reader import read_feed
from harness_evolve.radar.sources import FEEDS, Feed, production_policy
from tests.harness_evolve.radar.feed_site import FeedSite

LISTED = "https://antigravity.google/api/releases.json"
# Each one looks like the listed host to somebody, and leads elsewhere, or could.
ELSEWHERE = (
    "https://evil.example?@antigravity.google/x",
    "https://evil.example#@antigravity.google/x",
    "https://antigravity.google@evil.example.net/x",
    "https://antigravity.google:x@evil.example.net/x",
    "https://evil.example\\@antigravity.google/x",
    "https://antigravity.google\\.evil.example/x",
    "https://antigravity.google:8443/x",
    "https://antigravity.google:/x",
    "https://antigravity.google./x",
    "https://antigravity.google.evil.example/x",
    "https://evil.example/antigravity.google",
    "https://xn--ntigravity-9za.google/x",
    "https://\u0430ntigravity.google/x",
    "https://antigravity\u3002google/x",
    "https://antigravity.google\t/x",
    "https://antigravity.google/x\r\nHost: evil.example",
    "https://antigravity.google/x y",
    " https://antigravity.google/x",
    "https://antigravity.google/\u03b1",
    "https:/antigravity.google/x",
    "https:antigravity.google/x",
    "//antigravity.google/x",
    "http://antigravity.google/x",
    "ftp://antigravity.google/x",
    "file:///etc/hosts",
    "javascript:alert(1)//antigravity.google/",
    "https://[::1]/x",
    "https://127.0.0.1/x",
    "",
    "https://antigravity.google/" + "x" * MOST_LETTERS,
)


@pytest.mark.parametrize("text", ELSEWHERE)
def test_an_address_that_leads_elsewhere_is_no_address(text: str) -> None:
    with pytest.raises(EvolveFailure) as refused:
        address_of(text, production_policy())
    assert refused.value.code in ("ERR_FEED_ADDRESS", "ERR_FEED_SCHEME", "ERR_FEED_HOST")


def test_the_listed_addresses_are_read_as_they_are_written() -> None:
    for feed in FEEDS:
        place = address_of(feed.url, production_policy())
        assert (place.scheme, place.port, place.text) == ("https", 443, feed.url)
    page = "https://antigravity.google/docs/changelog/?tab=app#rel-hub-2.43.1"
    loud = page.replace("google", "GOOGLE").replace("https", "HTTPS")
    place = address_of(loud, HostPolicy(("https",), frozenset({"antigravity.google"})))
    assert (place.host, place.path, place.target) == (
        "antigravity.google",
        "/docs/changelog/",
        "/docs/changelog/?tab=app",
    )
    assert place.text == page


@pytest.mark.parametrize(
    "location",
    [
        "http://{other}?@127.0.0.1:{port}/atom.xml",
        "http://{other}#@127.0.0.1:{port}/atom.xml",
        "http://127.0.0.1:{port}@{other}/atom.xml",
        "http://{other}\\@127.0.0.1:{port}/atom.xml",
        "http://{other}/atom.xml",
        "//{other}/atom.xml",
        "http://localhost:{port}/atom.xml",
        "https://127.0.0.1:{port}/atom.xml",
        "http://[127.0.0.1/atom.xml",
    ],
)
def test_no_redirect_leads_to_another_server(location: str) -> None:
    """Two real servers. The second one is never asked for anything."""
    with FeedSite() as site, FeedSite() as other:
        target = location.format(port=site.port, other=f"127.0.0.1:{other.port}")
        site.serve("/moved", b"", status=302, headers={"Location": target})
        feed = Feed("test", "Test feed", f"{site.base}/moved", "atom", "test")
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed, NetworkTransport(), site.policy)
        assert refused.value.code in ("ERR_FEED_ADDRESS", "ERR_FEED_SCHEME", "ERR_FEED_HOST")
        assert (site.paths(), other.paths()) == (["/moved"], [])
