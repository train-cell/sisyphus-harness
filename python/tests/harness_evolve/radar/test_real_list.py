"""The six feeds of the real list, read over https as the program reads them: each at its own path,
in its own shape, up to the card that a person sees. Only the hosts are another one: a server on
this computer stands in for the public sites, with a certificate that the test has made."""

from __future__ import annotations

import ssl
import subprocess
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_evolve.clock import SimClock
from harness_evolve.radar.address import address_of
from harness_evolve.radar.sources import FEEDS, Feed, production_policy
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_evolve.radar.radar_support import a_kernel, all_cards, read_from, switched_on
from tests.harness_evolve.radar.saved import sample

NOW = datetime(2026, 12, 24, 23, 0, tzinfo=UTC)
SHAPES = {"claude-code": "updates.synthetic.md", "antigravity": "products.synthetic.json"}


def a_certificate(folder: Path, names: str) -> tuple[ssl.SSLContext, Path]:
    key, certificate = folder / "key.pem", folder / "cert.pem"
    settings = folder / "openssl.cnf"
    settings.write_text(
        "[req]\ndistinguished_name=who\nx509_extensions=more\nprompt=no\n[who]\nCN=feeds\n"
        f"[more]\nsubjectAltName={names}\nbasicConstraints=critical,CA:TRUE\n"
    )
    words = ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"]
    files = ["-config", str(settings), "-keyout", str(key), "-out", str(certificate)]
    subprocess.run([*words, *files], check=True, capture_output=True)
    secure = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    secure.load_cert_chain(certificate, key)
    return secure, certificate


def here(feed: Feed, site: FeedSite) -> Feed:
    """The same feed, on the server of the test."""
    place = address_of(feed.url, production_policy())
    body = sample(SHAPES.get(feed.feed_id, "github.synthetic.xml"), site.base)
    if feed.feed_id not in SHAPES:
        project = place.path.removeprefix("/").removesuffix("/releases.atom")
        body = body.replace(b"maker/agent", project.encode())
    site.serve(place.path, body)
    return replace(feed, url=f"{site.base}{place.target}")


def test_every_feed_of_the_list_becomes_cards_with_source_and_licence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secure, certificate = a_certificate(tmp_path, "IP:127.0.0.1")
    monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
    with a_kernel() as lab, FeedSite(secure=secure) as site:
        switched_on(lab)
        report = read_from(
            site, lab.home, lab.system, SimClock(NOW), [here(f, site) for f in FEEDS]
        )
        assert [(one.feed_id, one.status) for one in report.feeds] == [
            (feed.feed_id, "read") for feed in FEEDS
        ]
        made = {one.feed_id: one.outcome.cards for one in report.feeds if one.outcome is not None}
        cards = {card["idea_id"]: card for card in all_cards(lab.system)}
        for feed in FEEDS:
            assert len(made[feed.feed_id]) == (2 if feed.feed_id in SHAPES else 1), feed
            for idea_id in made[feed.feed_id]:
                card = cards.pop(idea_id)
                assert card["license"] == feed.licence
                assert card["source_url"].startswith(f"{site.base}{feed.below}")
                assert card["source_version"] in card["summary"]
        assert cards == {}


@pytest.mark.parametrize("names", ["IP:127.0.0.1", "DNS:localhost"])
def test_a_site_that_cannot_prove_its_name_is_not_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, names: str
) -> None:
    """Once nobody vouches for the certificate, and once it is the one of another name."""
    secure, certificate = a_certificate(tmp_path, names)
    if "localhost" in names:
        monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
    with a_kernel() as lab, FeedSite(secure=secure) as site:
        switched_on(lab)
        report = read_from(site, lab.home, lab.system, SimClock(NOW), [here(FEEDS[0], site)])
        [one] = report.feeds
        assert (one.status, one.code) == ("refused", "ERR_FEED_UNREACHABLE")
        assert (site.paths(), all_cards(lab.system)) == ([], [])
