"""The reader against a real HTTP server on 127.0.0.1: redirects, ETag, slow, giant and cut-off
feeds, and the limits of count and size. The feed server stands in for the public feeds (see
feed_site.py)."""

from __future__ import annotations

import time

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.limits import MAX_BODY_BYTES, MAX_ITEMS
from harness_evolve.radar.reader import read_feed
from harness_evolve.radar.sources import Feed, HostPolicy, production_policy
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_protocol.client_support import wait_until

# The live reader is one process with its own policy. A test gives it the one host of the server.
LOOPBACK = HostPolicy(schemes=("http",), hosts=frozenset({"127.0.0.1"}))
# A short deadline makes the slow-feed test quick. It is the same code path as the production one.
SHORT_DEADLINE_S = 1.5


def feed(site: FeedSite, path: str, kind: str) -> Feed:
    return Feed("test", "Test feed", f"{site.base}{path}", kind, "test")


def test_reads_a_feed_over_http_with_only_the_generic_client_name() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/atom.xml", "atom"), NetworkTransport(), LOOPBACK)
        assert result.parsed is not None
        assert len(result.parsed.items) == 2
        (path, headers) = site.requests[0]
        assert path == "/atom.xml"
        assert headers["user-agent"] == "harness-radar"
        # Only the headers of the reader and of the connection are sent: no cookie, no token.
        assert set(headers) == {"host", "user-agent", "accept-encoding"}


def test_a_redirect_on_the_same_host_is_followed() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/same-host", "atom"), NetworkTransport(), LOOPBACK)
        assert result.parsed is not None
        assert len(result.parsed.items) == 2
        assert result.url == f"{site.base}/atom.xml"


def test_a_redirect_to_another_host_is_refused() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/other-host", "atom"), NetworkTransport(), LOOPBACK)
        assert refused.value.code == "ERR_FEED_HOST"
        # The reader never connected to the other name: the server saw only the first request.
        assert site.paths() == ["/other-host"]


def test_an_address_outside_the_policy_is_refused_before_any_connection() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/atom.xml", "atom"), NetworkTransport(), production_policy())
        assert refused.value.code == "ERR_FEED_SCHEME"
        assert site.paths() == []


def test_the_etag_is_sent_again_and_a_304_changes_nothing() -> None:
    with FeedSite() as site:
        first = read_feed(feed(site, "/etag.md", "markdown"), NetworkTransport(), LOOPBACK)
        assert first.parsed is not None
        assert first.etag == '"rev-1"'
        second = read_feed(
            feed(site, "/etag.md", "markdown"),
            NetworkTransport(),
            LOOPBACK,
            etag=first.etag,
        )
        assert second.parsed is None
        assert second.etag == '"rev-1"'
        assert site.requests[1][1]["if-none-match"] == '"rev-1"'


def test_a_slow_feed_is_stopped_at_the_deadline() -> None:
    with FeedSite() as site:
        started = time.monotonic()
        with pytest.raises(EvolveFailure) as refused:
            read_feed(
                feed(site, "/slow", "json"),
                NetworkTransport(),
                LOOPBACK,
                deadline_s=SHORT_DEADLINE_S,
            )
        assert refused.value.code == "ERR_FEED_TIMEOUT"
        # The server first sends, and then waits for the reader to close the connection.
        assert wait_until(lambda: site.event("slow-closed").is_set(), 30)
        assert time.monotonic() - started < 30


def test_a_giant_feed_is_refused_before_it_is_read_whole() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/giant", "json"), NetworkTransport(), LOOPBACK)
        assert refused.value.code == "ERR_FEED_TOO_LARGE"
        # The reader stopped at its limit, so the server could not write the whole body.
        assert wait_until(lambda: site.event("giant-done").is_set(), 30)
        assert site.outcomes["giant-written-in-full"] is False
        assert MAX_BODY_BYTES > 0


def test_a_cut_off_feed_gives_no_items() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/cut", "json"), NetworkTransport(), LOOPBACK)
        assert refused.value.code == "ERR_FEED_CUT_OFF"


def test_more_items_than_the_count_limit_keep_only_the_limit() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/flood", "rss"), NetworkTransport(), LOOPBACK)
        assert result.parsed is not None
        assert len(result.parsed.items) == MAX_ITEMS
        assert result.parsed.dropped == 50


def test_a_feed_that_answers_with_an_error_status_is_refused() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/status500", "json"), NetworkTransport(), LOOPBACK)
        assert refused.value.code == "ERR_FEED_STATUS"
