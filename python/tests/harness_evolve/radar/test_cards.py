"""Idea cards in the real kernel: each card has its source and licence, the same item is one card,
and a card with an insecure source is not recorded (plan §10.2, Appendix A idea_cards)."""

from __future__ import annotations

from datetime import UTC, datetime

from harness_evolve.radar.cards import record
from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.parse_xml import parse_xml
from harness_evolve.radar.sources import HostPolicy
from tests.harness_evolve.radar.radar_support import a_kernel, all_cards, sample

BASE = "https://feed.example.com"
POLICY = HostPolicy(schemes=("https",), hosts=frozenset({"feed.example.com"}))
NOW = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)


def test_every_card_has_source_and_license_in_the_kernel() -> None:
    with a_kernel() as kernel:
        parsed = parse_xml(sample("atom.synthetic.xml", BASE), BASE)
        outcome = record(kernel.system, parsed, POLICY, NOW)
        assert len(outcome.cards) == 2
        cards = all_cards(kernel.system)
        assert len(cards) == 2
        for card in cards:
            assert card["source_url"].startswith("https://feed.example.com/notes/")
            assert card["license"] == "unknown"
            assert card["state"] == "new"
            assert card["summary"].strip()
        assert {card["source_version"] for card in cards} == {"2.1.0", "2.0.9"}


def test_a_card_without_a_secure_source_is_not_recorded() -> None:
    insecure = Item(
        version="3.0.0",
        title="Release 3.0.0 with hooks",
        link="http://feed.example.com/notes/3.0.0",
        published=None,
        body="Hooks.",
        statements=(),
    )
    with a_kernel() as kernel:
        outcome = record(kernel.system, Parsed(items=(insecure,)), POLICY, NOW)
        assert outcome.cards == ()
        assert outcome.skipped == (("no_source", outcome.skipped[0][1]),)
        assert all_cards(kernel.system) == []


def test_the_same_item_twice_is_one_card() -> None:
    with a_kernel() as kernel:
        parsed = parse_xml(sample("atom.synthetic.xml", BASE), BASE)
        first = record(kernel.system, parsed, POLICY, NOW)
        second = record(kernel.system, parsed, POLICY, NOW)
        assert first.cards == second.cards
        assert len(all_cards(kernel.system)) == 2


def test_the_same_item_with_other_text_is_refused_and_no_second_card_appears() -> None:
    original = Item(
        version="2.1.0",
        title="Release 2.1.0 with hooks",
        link="https://feed.example.com/notes/2.1.0",
        published=None,
        body="Hooks for the tool loop.",
        statements=(),
    )
    changed = Item(
        version="2.1.0",
        title="Release 2.1.0 with hooks",
        link="https://feed.example.com/notes/2.1.0",
        published=None,
        body="Hooks for the tool loop, now with other words.",
        statements=(),
    )
    with a_kernel() as kernel:
        record(kernel.system, Parsed(items=(original,)), POLICY, NOW)
        again = record(kernel.system, Parsed(items=(changed,)), POLICY, NOW)
        assert again.cards == ()
        assert again.refused and again.refused[0][0] == "ERR_COMMAND_CONFLICT"
        assert len(all_cards(kernel.system)) == 1
