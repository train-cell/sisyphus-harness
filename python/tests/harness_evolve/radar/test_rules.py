"""The fixed rules that decide whether an item becomes an idea card. Each decision names its
reason in English and in Greek, and no model decides anything (plan §10.2)."""

from __future__ import annotations

from datetime import UTC, datetime

from harness_evolve.radar.item import Item
from harness_evolve.radar.rules import judge, parse_when
from harness_evolve.radar.sources import HostPolicy

NOW = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
POLICY = HostPolicy(schemes=("https",), hosts=frozenset({"code.claude.com"}))


def item(**changes: object) -> Item:
    fields: dict[str, object] = {
        "version": "2.1.0",
        "title": "Release 2.1.0: hooks",
        "link": "https://code.claude.com/docs/en/changelog.md#2.1.0",
        "published": "2026-12-20",
        "body": "New hook events for the tool loop.",
        "statements": (),
    }
    fields.update(changes)
    return Item(**fields)  # type: ignore[arg-type]


def test_each_rule_names_its_reason_in_english_and_greek() -> None:
    cases = [
        item(),
        item(version=None),
        item(link="https://evil.example/2.1.0"),
        item(published="2026-13-45"),
        item(published="2099-01-01"),
        item(published="2000-01-01"),
        item(title="Readme", body="Fixed a typo in the readme."),
    ]
    for case in cases:
        verdict = judge(case, POLICY, NOW)
        assert verdict.reason_en, verdict
        assert verdict.reason_el, verdict
        assert any("\u0370" <= sign <= "\u03ff" for sign in verdict.reason_el), verdict


def test_an_item_without_a_version_is_no_release() -> None:
    verdict = judge(item(version=None, title="Hooks for everyone"), POLICY, NOW)
    assert verdict.keep is False
    assert verdict.code == "no_version"


def test_a_source_that_is_not_https_on_the_feed_host_is_no_card() -> None:
    for link in ("http://code.claude.com/x", "https://evil.example/x", "javascript:alert(1)"):
        verdict = judge(item(link=link), POLICY, NOW)
        assert verdict.keep is False, link
        assert verdict.code == "no_source"


def test_a_topic_in_greek_or_english_makes_an_item_relevant() -> None:
    english = judge(item(body="New hook events for the tool loop."), POLICY, NOW)
    assert english.keep is True
    assert english.code == "relevant"
    assert "hook" in english.reason_en
    greek = judge(item(title="Νέα εργαλεία", body="Για τη μνήμη των πρακτόρων."), POLICY, NOW)
    assert greek.keep is True
    assert "εργαλεία" in greek.reason_el
    unrelated = judge(item(title="Readme", body="Fixed a typo in the readme."), POLICY, NOW)
    assert unrelated.keep is False
    assert unrelated.code == "no_topic"


def test_a_zero_width_sign_inside_a_topic_does_not_hide_it() -> None:
    hidden = judge(item(body="New ho\u200bok events."), POLICY, NOW)
    assert hidden.keep is True


def test_a_wrong_date_is_refused_and_a_future_or_old_date_is_no_card() -> None:
    wrong = judge(item(published="2026-13-45"), POLICY, NOW)
    assert (wrong.keep, wrong.code) == (False, "wrong_date")
    future = judge(item(published="2099-01-01"), POLICY, NOW)
    assert (future.keep, future.code) == (False, "future_date")
    old = judge(item(published="2000-01-01"), POLICY, NOW)
    assert (old.keep, old.code) == (False, "too_old")


def test_an_item_without_a_date_is_kept_and_its_age_is_not_checked() -> None:
    verdict = judge(item(published=None), POLICY, NOW)
    assert verdict.keep is True


def test_the_dates_of_the_feeds_are_read() -> None:
    assert parse_when("2026-12-20T10:00:00Z") == datetime(2026, 12, 20, 10, tzinfo=UTC)
    assert parse_when("2026-12-18") == datetime(2026, 12, 18, tzinfo=UTC)
    assert parse_when("Wed, 16 Dec 2026 09:00:00 +0000") == datetime(2026, 12, 16, 9, tzinfo=UTC)
    assert parse_when("2026-13-45") is None
    assert parse_when("not a date") is None
