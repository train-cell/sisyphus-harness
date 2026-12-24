"""The feeds the radar reads: only the addresses that the docs write down, and each one says
where."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.radar.sources import FEEDS, WITHOUT_ADDRESS, production_policy

PLAN = Path(__file__).resolve().parents[4] / "docs" / "PLAN.md"


def test_the_feeds_are_the_two_addresses_in_the_docs() -> None:
    plan = PLAN.read_text(encoding="utf-8")
    addresses = {feed.url for feed in FEEDS}
    assert addresses == {
        "https://code.claude.com/docs/en/changelog.md",
        "https://antigravity.google/api/releases.json",
    }
    for address in addresses:
        assert address in plan
    assert {feed.kind for feed in FEEDS} == {"markdown", "json"}


def test_the_feeds_without_a_written_address_are_named_with_the_reason() -> None:
    names = {name for name, _, _ in WITHOUT_ADDRESS}
    assert names == {"codex", "pi", "oh-my-pi", "hermes"}
    for _, _, reason in WITHOUT_ADDRESS:
        assert reason


def test_the_production_policy_is_https_on_the_listed_hosts_only() -> None:
    policy = production_policy()
    assert policy.schemes == ("https",)
    assert policy.hosts == frozenset({"code.claude.com", "antigravity.google"})
