"""When the radar reads: off in a fresh profile, each feed once a day, only when the kernel says
that the computer has room, and only while its switch is on (plan §10.2, §16.3). Every pass here is
a radar that has just been started, so nothing is known but what was kept."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from harness_evolve.clock import SimClock
from harness_evolve.radar.schedule import KEPT, RADAR_SWITCH, PassReport
from harness_evolve.radar.sources import Feed
from harness_protocol.client import KernelClient
from tests.harness_evolve.observe.evolve_support import Json, Work
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_evolve.radar.radar_support import a_kernel, all_cards, read_from, switched_on
from tests.harness_memory.memory_support import Lab

START = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)


def feed(site: FeedSite, path: str = "/atom.xml", name: str = "atom") -> Feed:
    return Feed(name, f"Test {name}", f"{site.base}{path}", "atom", "test")


def a_pass(lab: Lab, site: FeedSite, clock: SimClock, *feeds: Feed) -> PassReport:
    return read_from(site, lab.home, lab.system, clock, feeds or (feed(site),))


def said(report: PassReport) -> list[tuple[str, str | None]]:
    return [(one.status, one.code) for one in report.feeds]


def test_live_reading_is_off_in_a_fresh_profile() -> None:
    with a_kernel() as lab, FeedSite() as site:
        report = a_pass(lab, site, SimClock(START))
        assert (report.ran, report.why) == (False, "off")
        assert (site.paths(), all_cards(lab.system)) == ([], [])
        assert not (lab.home / KEPT).exists()


def test_the_switch_on_reads_the_feed_and_keeps_its_cards() -> None:
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        report = a_pass(lab, site, SimClock(START))
        assert (report.ran, report.why, said(report)) == (True, "read", [("read", None)])
        assert site.paths() == ["/atom.xml"]
        assert len(all_cards(lab.system)) == 2
        # Only the owner of this computer can read what was kept.
        assert (lab.home / KEPT).parent.stat().st_mode & 0o077 == 0


@pytest.mark.parametrize("which", ["off", "damaged", "missing"])
def test_the_kill_switch_stops_the_radar_too(which: str) -> None:
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        file = lab.home / "config" / "killswitch.json"
        if which == "damaged":
            file.write_text("{")
        elif which == "missing":
            file.unlink()
        else:
            wish: Json = {"evolution_enabled": False, "growth_enabled": True}
            lab.owner.call("guards.set_killswitch", wish)
        report = a_pass(lab, site, SimClock(START))
        assert (report.ran, report.why, site.paths()) == (False, "kill_switch", [])


def test_each_feed_is_read_once_a_day_also_by_a_program_that_was_started_again() -> None:
    clock = SimClock(START)
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        assert a_pass(lab, site, clock).ran is True
        again = a_pass(lab, site, clock)
        assert (again.ran, again.why) == (False, "already_today")
        clock.advance(timedelta(hours=14, minutes=59))
        assert a_pass(lab, site, clock).ran is False
        # Midnight in UTC.
        clock.advance(timedelta(minutes=1))
        assert a_pass(lab, site, clock).ran is True
        assert site.paths() == ["/atom.xml"] * 2
        assert len(all_cards(lab.system)) == 2


def test_the_mark_of_a_feed_is_kept_for_the_next_day() -> None:
    clock = SimClock(START)
    with a_kernel() as lab, FeedSite() as site:
        marked = Feed("etag", "Test", f"{site.base}/etag.md", "markdown", "test")
        switched_on(lab)
        assert said(a_pass(lab, site, clock, marked)) == [("read", None)]
        for _ in range(2):
            clock.advance(timedelta(days=1))
            assert said(a_pass(lab, site, clock, marked)) == [("not_modified", None)]
        marks = [headers.get("if-none-match") for _, headers in site.requests]
        assert marks == [None, '"rev-1"', '"rev-1"']


def test_a_pass_that_could_read_nothing_does_not_use_up_the_day() -> None:
    clock = SimClock(START)
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        site.serve("/atom.xml", b"", status=503)
        good = feed(site, "/github.xml", "good")
        first = a_pass(lab, site, clock, feed(site), good)
        # The other feed is read all the same.
        assert said(first) == [("refused", "ERR_FEED_STATUS"), ("read", None)]
        soon = a_pass(lab, site, clock, feed(site), good)
        assert (soon.ran, soon.why, said(soon)) == (
            False,
            "waits",
            [("waits", None), ("already_today", None)],
        )
        del site.served["/atom.xml"]
        clock.advance(timedelta(hours=1))
        later = a_pass(lab, site, clock, feed(site), good)
        assert said(later) == [("read", None), ("already_today", None)]
        assert site.paths() == ["/atom.xml", "/github.xml", "/atom.xml"]


@pytest.mark.parametrize("kept", ["", "{", "[]", '{"atom": 1}', '{"atom": {"read_at": 5}}'])
def test_a_damaged_memory_of_the_last_pass_reads_once_more_and_makes_no_second_card(
    kept: str,
) -> None:
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        a_pass(lab, site, SimClock(START))
        (lab.home / KEPT).write_text(kept)
        report = a_pass(lab, site, SimClock(START))
        assert report.feeds[0].outcome is not None
        assert (report.feeds[0].outcome.cards, len(report.feeds[0].outcome.known)) == ([], 2)
        assert len(all_cards(lab.system)) == 2
        assert json.loads((lab.home / KEPT).read_text())["atom"]["read_at"].startswith("2026-12-24")


def test_a_second_pass_leaves_the_reading_to_the_first_one() -> None:
    """A person may start one while the one of the night works."""
    with a_kernel() as lab, FeedSite() as site, ThreadPoolExecutor(1) as beside:
        switched_on(lab)
        held = feed(site, "/held.xml")

        def of_the_night() -> PassReport:
            with KernelClient.connect(lab.home, "system") as system:
                return read_from(site, lab.home, system, SimClock(START), [held])

        try:
            first = beside.submit(of_the_night)
            assert site.event("held-asked").wait(30)
            second = a_pass(lab, site, SimClock(START), held)
        finally:
            site.event("held-go").set()
        assert (second.ran, second.why, second.feeds) == (False, "at_work", ())
        assert said(first.result(60)) == [("read", None)]
        assert a_pass(lab, site, SimClock(START), held).why == "already_today"
        assert site.paths() == ["/held.xml"]


def test_a_pass_that_can_note_nothing_asks_nobody() -> None:
    """Otherwise each call of it would ask the public pages again."""
    clock = SimClock(START)
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        a_pass(lab, site, clock)
        clock.advance(timedelta(days=1))
        folder = (lab.home / KEPT).parent
        folder.chmod(0o500)
        try:
            with pytest.raises(OSError):
                a_pass(lab, site, clock)
        finally:
            folder.chmod(0o700)
        assert site.paths() == ["/atom.xml"]
        assert said(a_pass(lab, site, clock)) == [("read", None)]


def test_a_clock_that_was_set_back_stops_nothing_for_long() -> None:
    clock = SimClock(START + timedelta(days=300))
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        site.serve("/atom.xml", b"", status=503)
        assert said(a_pass(lab, site, clock)) == [("refused", "ERR_FEED_STATUS")]
        del site.served["/atom.xml"]
        clock.advance(timedelta(days=-300))
        assert said(a_pass(lab, site, clock)) == [("read", None)]


def test_no_reading_while_the_computer_or_a_person_is_busy() -> None:
    with a_kernel() as lab, FeedSite() as site:
        switched_on(lab)
        lab.is_busy(True)
        busy = a_pass(lab, site, SimClock(START))
        assert (busy.ran, busy.why, busy.waits_for) == (False, "not_idle", ("load",))
        lab.is_busy(False)
        run_id = a_person_waits(lab)
        busy = a_pass(lab, site, SimClock(START))
        assert (busy.ran, busy.why, busy.waits_for) == (False, "not_idle", ("foreground",))
        lab.owner.call("run.cancel", {"run_id": run_id, "reason": "user_cancelled"})
        # The passes that did not read have not used up the day.
        assert site.paths() == []
        assert a_pass(lab, site, SimClock(START)).ran is True


def a_person_waits(lab: Lab) -> str:
    return Work(lab).begin("Διάβασε το αρχείο")


def test_a_damaged_switch_value_means_off() -> None:
    with a_kernel() as lab, FeedSite() as site:
        # A number where a switch belongs is a damaged value, and it counts as off.
        number: Json = {"kind": "number", "value": 1}
        wish: Json = {"flag_id": RADAR_SWITCH, "model_id": "*", "value": number}
        zero: Json = {"kind": "number", "value": 0}
        lab.system.call("flags.set", {**wish, "default_value": zero, "proven_benefit": False})
        report = a_pass(lab, site, SimClock(START))
        assert (report.ran, report.why, site.paths()) == (False, "off", [])
