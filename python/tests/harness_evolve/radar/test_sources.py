"""The feeds that the radar reads: the six projects of the plan, each with a place of its own."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.radar.address import address_of
from harness_evolve.radar.license import allows_code
from harness_evolve.radar.sources import FEEDS, production_policy

PLAN = Path(__file__).resolve().parents[4] / "docs" / "PLAN.md"


def test_the_six_projects_of_the_plan_have_a_feed() -> None:
    plan = PLAN.read_text(encoding="utf-8")
    [line] = [one for one in plan.split("\n") if one.startswith("- **Radar:**")]
    assert len(FEEDS) == len({feed.feed_id for feed in FEEDS}) == 6
    for feed in FEEDS:
        assert feed.name in line
        assert feed.noted
    for address in FEEDS[0].url, FEEDS[1].url:
        assert address in plan


def test_the_production_policy_is_https_on_the_hosts_of_the_feeds_only() -> None:
    policy = production_policy()
    assert (policy.schemes, policy.port) == (("https",), None)
    assert policy.hosts == {address_of(feed.url, policy).host for feed in FEEDS}
    for feed in FEEDS:
        assert feed.below.startswith("/") and len(feed.below) > 1


def test_code_may_come_only_from_projects_whose_licence_the_plan_has_noted() -> None:
    plan = PLAN.read_text(encoding="utf-8")
    table = [one for one in plan.split("\n") if one.startswith("| **")]
    for feed in FEEDS:
        if not allows_code(feed.licence):
            continue
        [row] = [one for one in table if one.startswith(f"| **{feed.name}**")]
        assert row.split("|")[2].strip().startswith(feed.licence), feed.name
    assert {feed.feed_id for feed in FEEDS if not allows_code(feed.licence)} == {
        "claude-code",
        "antigravity",
    }
