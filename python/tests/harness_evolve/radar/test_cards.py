"""Idea cards in the real kernel: each card has its source and licence, the same item is one card
for ever, and a person gets the newest few and not hundreds (plan §10.2, Appendix A idea_cards)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.cards import Outcome, newest_first, record
from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.limits import MAX_CARDS
from harness_evolve.radar.parse_json import parse_json
from harness_evolve.radar.parse_xml import parse_xml
from harness_evolve.radar.sources import Feed
from tests.harness_evolve.radar.radar_support import a_kernel, all_cards, ledger_tables
from tests.harness_evolve.radar.saved import sample
from tests.harness_memory.memory_support import Lab

BASE = "https://feed.example.com"
FEED = Feed("test", "Test feed", f"{BASE}/feed", "atom", "test", "MIT")
POLICY = HostPolicy(schemes=("https",), hosts=frozenset({"feed.example.com"}))
NOW = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)


def item(number: int = 0, **more: str | None) -> Item:
    fields: dict[str, str | None] = {
        "version": f"2.{number}.0",
        "title": f"Release 2.{number}.0 with hooks",
        "link": f"{BASE}/notes/2.{number}.0",
        "published": None,
        "body": "Hooks for the tool loop.",
    }
    return Item(**(fields | more))  # type: ignore[arg-type]


def kept(kernel: Lab, *items: Item, feed: Feed = FEED, now: datetime = NOW) -> Outcome:
    return record(kernel.system, Parsed(items=items), feed, POLICY, now)


def test_every_card_has_source_and_license_in_the_kernel() -> None:
    with a_kernel() as kernel:
        parsed = parse_xml(sample("atom.synthetic.xml", BASE), BASE)
        outcome = record(kernel.system, parsed, FEED, POLICY, NOW)
        cards = all_cards(kernel.system)
        assert {card["idea_id"] for card in cards} == set(outcome.cards)
        assert {card["source_version"] for card in cards} == {"2.1.0", "2.0.9"}
        for card in cards:
            assert card["source_url"].startswith(f"{BASE}/notes/")
            assert (card["license"], card["state"]) == ("MIT", "new")
            assert card["summary"].strip()


def test_a_card_of_a_project_without_a_known_licence_says_so() -> None:
    nobody_knows = Feed("closed", "Closed", f"{BASE}/feed", "atom", "test")
    with a_kernel() as kernel:
        kept(kernel, item(body="Hooks.\nLicense: MIT"), feed=nobody_knows)
        [card] = all_cards(kernel.system)
        assert card["license"] == "unknown"


def test_a_card_without_a_secure_source_is_not_recorded() -> None:
    with a_kernel() as kernel:
        for link in ("http://feed.example.com/notes/2.0.0", None):
            outcome = kept(kernel, item(link=link))
            assert (outcome.cards, [one.code for one in outcome.skipped]) == ([], ["no_source"])
            # A person reads why in their language.
            assert "διεύθυνση πηγής" in outcome.skipped[0].reason_el
        assert all_cards(kernel.system) == []


def test_the_same_item_is_one_card_also_after_the_kernel_forgot_the_command(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = tmp_path / "clock"
    clock.write_text("0")
    # A debug build of the kernel moves its clock by the milliseconds in this file.
    monkeypatch.setenv("HARNESS_CLOCK", str(clock))
    with a_kernel() as kernel:
        first = kept(kernel, item())
        again = kept(kernel, item())
        assert (again.cards, again.known) == ([], first.cards)
        # Forty days later the kernel has cleaned up its commands, as it does at each start.
        clock.write_text(str(40 * 24 * 60 * 60 * 1000))
        with kernel.stopped():
            pass
        assert ledger_tables(kernel.home)["commands"] == []
        later = kept(kernel, item(), now=NOW + timedelta(days=40))
        assert (later.cards, later.known) == ([], first.cards)
        assert len(all_cards(kernel.system)) == 1


def test_another_text_under_the_same_address_changes_no_card_and_is_said() -> None:
    with a_kernel() as kernel:
        [card] = kept(kernel, item()).cards
        [before] = all_cards(kernel.system)
        again = kept(kernel, item(body="Hooks, and now other words."), item(1))
        assert (again.known, again.changed) == ([card], [card])
        # The rest of the feed is read all the same.
        assert len(again.cards) == 1
        assert before in all_cards(kernel.system)


def test_a_person_gets_the_newest_few_and_hears_how_many_there_were() -> None:
    items = [item(number) for number in range(MAX_CARDS + 30)]
    with a_kernel() as kernel:
        outcome = kept(kernel, *items)
        assert (len(outcome.cards), outcome.left_out) == (MAX_CARDS, 30)
        there = {card["source_version"] for card in all_cards(kernel.system)}
        # Without dates the first ones of the feed are the newest.
        assert there == {f"2.{number}.0" for number in range(MAX_CARDS)}
        # The next day brings one, and not the older ones that were left out.
        tomorrow = kept(kernel, item(99), *items)
        assert (len(tomorrow.cards), len(tomorrow.known)) == (1, MAX_CARDS - 1)


def test_the_newest_stand_first_also_when_a_feed_has_another_order() -> None:
    old, new = item(1, published="2026-12-01"), item(2, published="December 20, 2026")
    assert newest_first([old, new]) == [new, old]
    # When one of them has no date, the order of the feed counts.
    assert newest_first([old, item(3), new]) == [old, item(3), new]


def test_versions_for_testers_are_no_cards() -> None:
    parsed = parse_xml(sample("github.synthetic.xml", BASE), BASE)
    with a_kernel() as kernel:
        outcome = record(kernel.system, parsed, FEED, POLICY, NOW)
        assert [(one.code, one.items) for one in outcome.skipped] == [("early", 2)]
        [card] = all_cards(kernel.system)
        assert (card["source_version"], card["idea_id"]) == ("0.30.0", outcome.cards[0])


def test_two_products_with_the_same_number_are_two_cards() -> None:
    parsed = parse_json(sample("products.synthetic.json", BASE), f"{BASE}/api/releases.json")
    with a_kernel() as kernel:
        assert len(record(kernel.system, parsed, FEED, POLICY, NOW).cards) == 2
