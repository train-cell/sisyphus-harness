"""The fixed rules that decide whether an item becomes an idea card. Each decision names its
reason in English and in Greek, and no model decides anything (plan §10.2)."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from harness_evolve.radar.dates import date_in, parse_when
from harness_evolve.radar.item import Item
from harness_evolve.radar.rules import Verdict
from harness_evolve.radar.rules import judge as judged
from harness_evolve.radar.sources import FEEDS, production_policy

NOW = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
[FEED] = [feed for feed in FEEDS if feed.feed_id == "claude-code"]
[CODEX] = [feed for feed in FEEDS if feed.feed_id == "codex"]


def judge(one: Item) -> Verdict:
    return judged(one, FEED, production_policy(), NOW)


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
        item(version="2.1.0-beta.1"),
        item(title="Readme", body="Fixed a typo in the readme."),
    ]
    for case in cases:
        verdict = judge(case)
        assert verdict.reason_en, verdict
        assert verdict.reason_el, verdict
        assert any("\u0370" <= sign <= "\u03ff" for sign in verdict.reason_el), verdict


def test_an_item_without_a_version_is_no_release() -> None:
    verdict = judge(item(version=None, title="Hooks for everyone"))
    assert verdict.keep is False
    assert verdict.code == "no_version"


def test_a_source_that_is_not_https_on_the_feed_host_is_no_card() -> None:
    links = (
        "http://code.claude.com/docs/en/changelog.md",
        "https://evil.example/docs/en/changelog.md",
        "javascript:alert(1)",
        # Another listed host, and another page of the right one.
        "https://github.com/openai/codex/releases/tag/v2.1.0",
        "https://code.claude.com/docs/en/other.md",
        "https://code.claude.com/docs/en/changelog/../../../x",
        "https://code.claude.com/docs/en/changelog/%2E%2e/%2e%2E/x",
        "https://code.claude.com/docs/en/changelog%2f..%2fx",
        None,
    )
    for link in links:
        verdict = judge(item(link=link))
        assert verdict.keep is False, link
        assert verdict.code == "no_source"


def test_a_topic_in_greek_or_english_makes_an_item_relevant() -> None:
    english = judge(item(body="New hook events for the tool loop."))
    assert english.keep is True
    assert english.code == "relevant"
    assert "hook" in english.reason_en
    greek = judge(item(title="Νέα εργαλεία", body="Για τη μνήμη των πρακτόρων."))
    assert greek.keep is True
    assert "εργαλεία" in greek.reason_el
    unrelated = judge(item(title="Readme", body="Fixed a typo in the readme."))
    assert unrelated.keep is False
    assert unrelated.code == "no_topic"


@pytest.mark.parametrize("between", ["\n", "\r\n", "\t", "\u2028", "\x0b"])
def test_a_topic_at_the_begin_of_a_line_is_found(between: str) -> None:
    """The lists of GitHub come as lines without a sign before them."""
    first = judge(item(title="0.99.1", body=f"New{between}Hooks run in parallel"))
    assert (first.keep, first.code) == (True, "relevant")
    greek = judge(item(title="0.99.1", body=f"Νέα{between}Εργαλεία για όλους"))
    assert greek.keep is True


def test_a_zero_width_sign_inside_a_topic_does_not_hide_it() -> None:
    hidden = judge(item(body="New ho\u200bok events."))
    assert hidden.keep is True


def test_a_wrong_date_is_refused_and_a_future_or_old_date_is_no_card() -> None:
    wrong = judge(item(published="2026-13-45"))
    assert (wrong.keep, wrong.code) == (False, "wrong_date")
    future = judge(item(published="2099-01-01"))
    assert (future.keep, future.code) == (False, "future_date")
    old = judge(item(published="2000-01-01"))
    assert (old.keep, old.code) == (False, "too_old")


def test_an_item_without_a_date_is_kept_and_its_age_is_not_checked() -> None:
    verdict = judge(item(published=None))
    assert verdict.keep is True


@pytest.mark.parametrize(
    "changes",
    [
        {"version": "0.31.0-alpha.4", "title": "0.31.0-alpha.4 with tools"},
        {"version": "0.31.0-rc.1"},
        {"version": "0.30.1", "title": "0.30.1 tools", "tag": "canary.20261223T075256Z-v0.30.1"},
        {"version": "0.30.1", "title": "0.30.1 tools", "tag": "nightly-0.30.1"},
        {"version": "0.30.1", "title": "tools beta-0.30.1"},
    ],
)
def test_a_version_for_testers_is_no_card(changes: dict[str, object]) -> None:
    verdict = judge(item(**changes))
    assert (verdict.keep, verdict.code) == (False, "early")


def test_words_that_only_look_like_a_version_for_testers_change_nothing() -> None:
    kept = item(title="2.1.0: the beta of the tool is over", tag="rust-v2.1.0", body="Preview.")
    assert judge(kept).keep is True


def test_a_card_of_a_project_on_github_comes_from_the_releases_of_this_project() -> None:
    begin = "https://github.com"
    own = item(link=f"{begin}/openai/codex/releases/tag/rust-v2.1.0")
    assert judged(own, CODEX, production_policy(), NOW).keep is True
    for path in ("openai/codex-evil/releases/tag/v1", "evil/x/openai/codex/releases/"):
        verdict = judged(item(link=f"{begin}/{path}"), CODEX, production_policy(), NOW)
        assert (verdict.keep, verdict.code) == (False, "no_source")


def test_the_dates_of_the_feeds_are_read() -> None:
    assert parse_when("December 23, 2026") == datetime(2026, 12, 23, tzinfo=UTC)
    assert parse_when("Dec 3, 2026") == datetime(2026, 12, 3, tzinfo=UTC)
    assert parse_when("Decembre 3, 2026") is None
    assert date_in("## 2.1.0 (2026-12-20)") == "2026-12-20"
    assert date_in("2.1.357 - December 23, 2026") == "December 23, 2026"
    assert date_in("February 31, 2026 and 2026-02-31") is None
    assert parse_when("2026-12-20T10:00:00Z") == datetime(2026, 12, 20, 10, tzinfo=UTC)
    assert parse_when("2026-12-18") == datetime(2026, 12, 18, tzinfo=UTC)
    assert parse_when("Wed, 16 Dec 2026 09:00:00 +0000") == datetime(2026, 12, 16, 9, tzinfo=UTC)
    assert parse_when("2026-13-45") is None
    assert parse_when("not a date") is None
