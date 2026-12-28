"""The radar behind the proxy of a company (`config/network.json`, decision D143). The reader and
its connection are the real ones, and so is the file. The proxy and the feed stand here (see
company_proxy.py and feed_site.py); the name of the feed exists nowhere, so whoever would go around
the proxy finds nothing."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, cast

import pytest
from harness_evolve.__main__ import _read_feeds
from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import HostPolicy, address_of
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.reader import ReadResult, read_feed
from harness_evolve.radar.sources import FEEDS, Feed, production_policy
from tests.harness_evolve.radar.company_proxy import a_proxy_to
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_evolve.radar.radar_support import a_kernel, switched_on
from tests.harness_evolve.radar.test_real_list import a_certificate

HOST = "feed.example.com"


@pytest.fixture
def home(tmp_path: Path) -> Path:
    (tmp_path / "config").mkdir()
    return tmp_path


def network(home: Path, file: object, mode: int = 0o600) -> None:
    place = home / "config" / "network.json"
    place.write_text(file if isinstance(file, str) else json.dumps(file), encoding="utf-8")
    place.chmod(mode)


def read(home: Path, scheme: str = "http", deadline_s: float = 20.0) -> ReadResult:
    feed = Feed("test", "Test feed", f"{scheme}://{HOST}/atom.xml", "atom", "test")
    policy = HostPolicy((scheme,), frozenset({HOST}))
    return read_feed(feed, NetworkTransport(home), policy, deadline_s=deadline_s)


def test_a_feed_is_read_through_the_proxy_which_gets_its_name(home: Path) -> None:
    with FeedSite() as site, a_proxy_to(site.port) as proxy:
        network(home, {"proxy": proxy.address})
        found = read(home)
        assert found.parsed is not None
        assert len(found.parsed.items) == 2
        assert [head.split("\r\n")[0].rsplit(" ", 1)[0] for head in proxy.heads] == [
            f"CONNECT {HOST}:80"
        ]
        # Behind the proxy the feed hears what it always hears.
        [(path, headers)] = site.requests
        assert (path, headers["host"]) == ("/atom.xml", HOST)
        assert set(headers) == {"host", "user-agent", "accept-encoding"}


def test_the_certificates_of_the_company_count_and_no_other_ones(home: Path) -> None:
    secure, certificate = a_certificate(home, f"DNS:{HOST}")
    with FeedSite(secure=secure) as site, a_proxy_to(site.port) as proxy:
        network(home, {"proxy": proxy.address})
        with pytest.raises(EvolveFailure) as refused:
            read(home, "https")
        assert refused.value.code == "ERR_FEED_UNREACHABLE"
        (home / "config" / "company.pem").write_text(certificate.read_text())
        network(home, {"proxy": proxy.address, "certificates": "company.pem"})
        assert read(home, "https").parsed is not None
        network(home, {"proxy": proxy.address, "certificates": str(certificate)})
        assert read(home, "https").parsed is not None


@pytest.mark.parametrize("status", ["403 Forbidden", "407 Proxy Authentication Required"])
def test_nobody_goes_around_a_proxy_that_says_no(home: Path, status: str) -> None:
    with FeedSite() as site, a_proxy_to(site.port, f"HTTP/1.1 {status}\r\n\r\n".encode()) as proxy:
        network(home, {"proxy": proxy.address})
        with pytest.raises(EvolveFailure) as refused:
            read(home)
        assert refused.value.code == "ERR_FEED_PROXY"
        assert status[:3] in str(refused.value)
        assert site.paths() == []


def test_a_proxy_that_never_answers_is_not_waited_for_without_an_end(home: Path) -> None:
    with FeedSite() as site, a_proxy_to(site.port, None) as proxy:
        network(home, {"proxy": proxy.address})
        started = time.monotonic()
        with pytest.raises(EvolveFailure) as refused:
            read(home, deadline_s=1.0)
        assert refused.value.code == "ERR_FEED_TIMEOUT"
        assert time.monotonic() - started < 15


@pytest.mark.parametrize(
    "file",
    [
        "{",
        "[]",
        '{"proxy": "http://127.0.0.1:1", "proxy": "http://127.0.0.1:2"}',
        {"proxy": "http://127.0.0.1:1", "user": "me"},
        {"proxy": "http://127.0.0.1:1", "password_key": "corp-proxy"},
        {"user": "me", "password_key": "corp-proxy"},
        {"proxy": "http://127.0.0.1:1", "user": "me:tide", "password_key": "corp-proxy"},
        {"proxy": "http://127.0.0.1:1", "user": "me\ntide", "password_key": "corp-proxy"},
        {"proxy": "http://127.0.0.1:1", "user": "", "password_key": "corp-proxy"},
        {"proxy": "http://127.0.0.1:1", "user": "\u03bc" * 129, "password_key": "corp-proxy"},
        {"proxy": "http://127.0.0.1:1", "user": "me", "password_key": "The tide!"},
        {"proxy": "http://127.0.0.1:1", "names": "nobody"},
        {"proxy": "http://" + "me:tide" + "@127.0.0.1:1"},
        {"proxy": "https://127.0.0.1:1"},
        {"proxy": "http://127.0.0.1"},
        {"proxy": "http://127.0.0.1:0"},
        {"proxy": "http://127.0.0.1:70000"},
        {"proxy": 3128},
        {"certificates": "gone.pem"},
        {"certificates": "none.pem"},
        {"certificates": "open.pem"},
        '{"proxy": "http://127.0.0.1:1"}' + " " * 5000,
    ],
)
def test_a_file_that_does_not_count_stops_the_radar(home: Path, file: object) -> None:
    (home / "config" / "none.pem").write_text("nothing")
    a_certificate(home, f"DNS:{HOST}")
    certificate = home / "config" / "open.pem"
    certificate.write_text((home / "cert.pem").read_text())
    certificate.chmod(0o666)
    network(home, file)
    with pytest.raises(EvolveFailure) as refused:
        read(home)
    assert refused.value.code == "ERR_SETTINGS_INVALID"
    assert "config/network.json" in str(refused.value)
    assert "tide" not in str(refused.value)


def test_a_proxy_that_wants_a_password_is_not_asked_because_the_radar_has_none(home: Path) -> None:
    with FeedSite() as site, a_proxy_to(site.port) as proxy:
        person = {"user": "Μαρία", "password_key": "corp-proxy", "names": "proxy"}
        network(home, {"proxy": proxy.address, **person})
        with pytest.raises(EvolveFailure) as refused:
            read(home)
        assert refused.value.code == "ERR_FEED_PROXY"
        assert "only the kernel has it" in str(refused.value)
        assert proxy.heads == []


def test_a_file_that_others_can_change_does_not_count(home: Path) -> None:
    with FeedSite() as site, a_proxy_to(site.port) as proxy:
        network(home, {"proxy": proxy.address}, 0o666)
        with pytest.raises(EvolveFailure) as refused:
            read(home)
        assert refused.value.code == "ERR_SETTINGS_INVALID"
        assert proxy.heads == []


def test_the_command_of_the_radar_asks_the_proxy_for_each_page_of_its_list() -> None:
    """In this process, whose guard lets nobody out who would go around the proxy."""
    with a_kernel() as lab, a_proxy_to(0, b"HTTP/1.1 403 Forbidden\r\n\r\n") as proxy:
        switched_on(lab)
        (lab.home / "config").mkdir(exist_ok=True)
        network(lab.home, {"proxy": proxy.address})
        said = cast("dict[str, Any]", _read_feeds(lab.system, lab.home, SystemClock()))
        assert {(one["status"], one["code"]) for one in said["feeds"]} == {
            ("refused", "ERR_FEED_PROXY")
        }
        asked = {head.split()[1] for head in proxy.heads}
        assert asked == {f"{address_of(one.url, production_policy()).host}:443" for one in FEEDS}


def test_without_the_file_and_for_this_computer_there_is_no_proxy(home: Path) -> None:
    with FeedSite() as site, a_proxy_to(site.port) as proxy:
        feed = Feed("test", "Test feed", f"{site.base}/atom.xml", "atom", "test")
        assert read_feed(feed, NetworkTransport(home), site.policy).parsed is not None
        network(home, {"proxy": proxy.address})
        assert read_feed(feed, NetworkTransport(home), site.policy).parsed is not None
        assert proxy.heads == []
