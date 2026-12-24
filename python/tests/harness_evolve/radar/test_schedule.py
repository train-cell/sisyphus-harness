"""When the radar reads: off in a fresh profile, once a day in UTC on the clock that is passed in,
only when the computer is idle, and only while its switch is on (plan §10.2, §16.3)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from harness_evolve.clock import SimClock
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.schedule import RADAR_SWITCH, Radar
from harness_evolve.radar.sources import Feed, HostPolicy
from harness_protocol.client import KernelClient
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_evolve.radar.radar_support import a_kernel, all_cards, set_switch

LOOPBACK = HostPolicy(schemes=("http",), hosts=frozenset({"127.0.0.1"}))
START = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)


def radar_for(kernel_system: KernelClient, site: FeedSite, clock: SimClock) -> Radar:
    feed = Feed("atom", "Test atom", f"{site.base}/atom.xml", "atom", "test")
    return Radar(kernel_system, clock, NetworkTransport(), (feed,), LOOPBACK)


def test_live_reading_is_off_in_a_fresh_profile() -> None:
    with a_kernel() as kernel, FeedSite() as site:
        radar = radar_for(kernel.system, site, SimClock(START))
        report = radar.run_pass(idle=True)
        assert (report.ran, report.why) == (False, "off")
        assert site.paths() == []
        assert all_cards(kernel.system) == []


def test_the_switch_on_reads_the_feed_and_keeps_its_cards() -> None:
    with a_kernel() as kernel, FeedSite() as site:
        set_switch(kernel.system, RADAR_SWITCH, True)
        report = radar_for(kernel.system, site, SimClock(START)).run_pass(idle=True)
        assert (report.ran, report.why) == (True, "read")
        assert site.paths() == ["/atom.xml"]
        assert len(all_cards(kernel.system)) == 2


def test_one_reading_pass_per_utc_day() -> None:
    clock = SimClock(START)
    with a_kernel() as kernel, FeedSite() as site:
        set_switch(kernel.system, RADAR_SWITCH, True)
        radar = radar_for(kernel.system, site, clock)
        assert radar.run_pass(idle=True).ran is True
        again = radar.run_pass(idle=True)
        assert (again.ran, again.why) == (False, "already_today")
        # Fifteen hours later it is the next UTC day, and the radar reads once more.
        clock.advance(timedelta(hours=15))
        assert radar.run_pass(idle=True).ran is True
        assert site.paths() == ["/atom.xml", "/atom.xml"]


def test_no_reading_while_the_computer_is_not_idle() -> None:
    with a_kernel() as kernel, FeedSite() as site:
        set_switch(kernel.system, RADAR_SWITCH, True)
        radar = radar_for(kernel.system, site, SimClock(START))
        busy = radar.run_pass(idle=False)
        assert (busy.ran, busy.why) == (False, "not_idle")
        assert site.paths() == []
        # The pass that was not taken does not use up the day.
        assert radar.run_pass(idle=True).ran is True


def test_a_damaged_switch_value_means_off() -> None:
    with a_kernel() as kernel, FeedSite() as site:
        # A number where a switch belongs is a damaged value, and it counts as off.
        kernel.system.call(
            "flags.set",
            {
                "flag_id": RADAR_SWITCH,
                "model_id": "*",
                "value": {"kind": "number", "value": 1},
                "default_value": {"kind": "number", "value": 0},
                "proven_benefit": False,
            },
        )
        report = radar_for(kernel.system, site, SimClock(START)).run_pass(idle=True)
        assert (report.ran, report.why) == (False, "off")
        assert site.paths() == []
