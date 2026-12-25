"""The reader against a real HTTP server on 127.0.0.1: redirects, ETag, slow, giant and cut-off
feeds, and the limits of count and size. The feed server stands in for the public feeds (see
feed_site.py)."""

from __future__ import annotations

import socket
import threading
import time
from typing import Any

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.limits import MAX_BODY_BYTES, MAX_ITEMS
from harness_evolve.radar.reader import read_feed
from harness_evolve.radar.sources import Feed, production_policy
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_protocol.client_support import wait_until

# A short deadline makes the slow-feed test quick. It is the same code path as the production one.
SHORT_DEADLINE_S = 1.5


def feed(site: FeedSite, path: str, kind: str) -> Feed:
    return Feed("test", "Test feed", f"{site.base}{path}", kind, "test")


def test_reads_a_feed_over_http_with_only_the_generic_client_name() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/atom.xml", "atom"), NetworkTransport(), site.policy)
        assert result.parsed is not None
        assert len(result.parsed.items) == 2
        (path, headers) = site.requests[0]
        assert path == "/atom.xml"
        assert headers["user-agent"] == "harness-radar"
        # Only the headers of the reader and of the connection are sent: no cookie, no token.
        assert set(headers) == {"host", "user-agent", "accept-encoding"}


def test_a_redirect_on_the_same_host_is_followed() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/same-host", "atom"), NetworkTransport(), site.policy)
        assert result.parsed is not None
        assert len(result.parsed.items) == 2
        assert result.url == f"{site.base}/atom.xml"


def test_a_redirect_to_another_host_is_refused() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/other-host", "atom"), NetworkTransport(), site.policy)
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
        first = read_feed(feed(site, "/etag.md", "markdown"), NetworkTransport(), site.policy)
        assert first.parsed is not None
        assert first.etag == '"rev-1"'
        second = read_feed(
            feed(site, "/etag.md", "markdown"),
            NetworkTransport(),
            site.policy,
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
                site.policy,
                deadline_s=SHORT_DEADLINE_S,
            )
        assert refused.value.code == "ERR_FEED_TIMEOUT"
        # The server first sends, and then waits for the reader to close the connection.
        assert wait_until(lambda: site.event("slow-closed").is_set(), 30)
        assert time.monotonic() - started < 30


def test_a_giant_feed_is_refused_before_it_is_read_whole() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/giant", "json"), NetworkTransport(), site.policy)
        assert refused.value.code == "ERR_FEED_TOO_LARGE"
        # The reader stopped at its limit, so the server could not write the whole body.
        assert wait_until(lambda: site.event("giant-done").is_set(), 30)
        assert site.outcomes["giant-written-in-full"] is False
        assert MAX_BODY_BYTES > 0


def test_a_cut_off_feed_gives_no_items() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/cut", "json"), NetworkTransport(), site.policy)
        assert refused.value.code == "ERR_FEED_CUT_OFF"


def test_more_items_than_the_count_limit_keep_only_the_limit() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/flood", "rss"), NetworkTransport(), site.policy)
        assert result.parsed is not None
        assert len(result.parsed.items) == MAX_ITEMS
        assert result.parsed.dropped == 50


def test_a_feed_that_answers_with_an_error_status_is_refused() -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/status500", "json"), NetworkTransport(), site.policy)
        assert refused.value.code == "ERR_FEED_STATUS"


def test_headers_that_never_end_are_stopped_at_the_deadline() -> None:
    """Each byte comes in time, and only the whole read takes too long."""
    with FeedSite() as site:
        started = time.monotonic()
        with pytest.raises(EvolveFailure) as refused:
            read_feed(
                feed(site, "/slow-head", "json"),
                NetworkTransport(),
                site.policy,
                deadline_s=SHORT_DEADLINE_S,
            )
        assert refused.value.code == "ERR_FEED_TIMEOUT"
        assert time.monotonic() - started < 30
        assert wait_until(lambda: site.event("slow-head-closed").is_set(), 30)


@pytest.mark.parametrize(
    ("path", "code"),
    [
        ("/no-http", "ERR_FEED_UNREACHABLE"),
        ("/no-answer", "ERR_FEED_UNREACHABLE"),
        ("/wrong-chunk", "ERR_FEED_CUT_OFF"),
        ("/cut-chunk", "ERR_FEED_CUT_OFF"),
        ("/many-headers", "ERR_FEED_UNREACHABLE"),
    ],
)
def test_an_answer_that_is_no_answer_is_a_refusal(path: str, code: str) -> None:
    with FeedSite() as site:
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, path, "json"), NetworkTransport(), site.policy)
        assert refused.value.code == code


def test_a_length_that_is_no_number_is_left_aside() -> None:
    with FeedSite() as site:
        result = read_feed(feed(site, "/wrong-length", "json"), NetworkTransport(), site.policy)
        assert result.parsed is not None
        assert result.parsed.items == ()


def test_a_server_that_is_not_there_and_one_without_a_certificate_are_refusals() -> None:
    with FeedSite() as site:
        port = site.port
        secure = HostPolicy(("https",), frozenset({"127.0.0.1"}), port)
        speaks_no_tls = Feed("test", "Test", f"https://127.0.0.1:{port}/atom.xml", "atom", "test")
        with pytest.raises(EvolveFailure) as refused:
            read_feed(speaks_no_tls, NetworkTransport(), secure)
        assert refused.value.code == "ERR_FEED_UNREACHABLE"
        gone, policy = feed(site, "/atom.xml", "atom"), site.policy
    with pytest.raises(EvolveFailure) as refused:
        read_feed(gone, NetworkTransport(), policy)
    assert refused.value.code == "ERR_FEED_UNREACHABLE"


def test_a_name_that_nobody_answers_for_is_given_up_at_the_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """stands in: the lookup of names of the system, which has no timeout and which no test can make
    slow. It waits for the test and then does its work. Everything else is the real reader."""
    has_answer, really = threading.Event(), socket.getaddrinfo

    def lookup(*words: Any, **more: Any) -> Any:
        has_answer.wait(60)
        return really(*words, **more)

    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        monkeypatch.setattr(socket, "getaddrinfo", lookup)
        policy = HostPolicy(("http",), frozenset({"127.0.0.1"}), port)
        slow = Feed("test", "Test", f"http://127.0.0.1:{port}/atom.xml", "atom", "test")
        with pytest.raises(EvolveFailure) as refused:
            read_feed(slow, NetworkTransport(), policy, deadline_s=SHORT_DEADLINE_S)
        assert refused.value.code == "ERR_FEED_TIMEOUT"
        # The answer comes after all. Nobody asks for the page any more, and nothing stays open.
        has_answer.set()
        server.settimeout(30)
        late, _ = server.accept()
        with late:
            late.settimeout(30)
            assert late.recv(1) == b""


def test_a_mark_of_another_form_is_not_kept_and_not_sent() -> None:
    with FeedSite() as site:
        for mark in ("no-quotes", '"' + "x" * 300 + '"', '"a" "b"'):
            site.serve("/marked", b"[]", headers={"ETag": mark})
            found = read_feed(feed(site, "/marked", "json"), NetworkTransport(), site.policy)
            assert found.etag is None
        wrong = '"a"\r\nCookie: b'
        read_feed(feed(site, "/marked", "json"), NetworkTransport(), site.policy, etag=wrong)
        assert not {"if-none-match", "cookie"} & set(site.requests[-1][1])
        # Nobody asked for an unchanged answer, so it is none.
        site.serve("/unasked", b"", status=304)
        with pytest.raises(EvolveFailure) as refused:
            read_feed(feed(site, "/unasked", "json"), NetworkTransport(), site.policy)
        assert refused.value.code == "ERR_FEED_STATUS"
