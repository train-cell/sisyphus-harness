"""When the radar reads (plan §10.2, §16.3).

A pass reads every feed of the list, once a day in UTC, and only when three things hold: the switch
`evolve.radar` is on, the computer is idle (the caller says so), and no pass has run today. The
clock is the one that is passed in. A damaged switch value counts as off. Off is the default in a
fresh profile, so nothing is read until the owner switches it on.

The day of the last pass and the ETags are kept in this process. The kernel has no key-value method
for them yet, so after a restart the radar reads again: the cards do not double (see cards.py).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, date
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.cards import Outcome, record
from harness_evolve.radar.http import Transport
from harness_evolve.radar.reader import read_feed
from harness_evolve.radar.sources import Feed, HostPolicy
from harness_evolve.switches import is_on

RADAR_SWITCH: Final = "evolve.radar"


@dataclass(frozen=True, slots=True)
class FeedReport:
    feed_id: str
    # One of: read, not_modified, refused.
    status: str
    # The refusal code when the feed was refused, otherwise None.
    code: str | None
    outcome: Outcome | None


@dataclass(frozen=True, slots=True)
class PassReport:
    ran: bool
    # One of: read, off, not_idle, already_today.
    why: str
    feeds: tuple[FeedReport, ...] = field(default_factory=tuple)


class Radar:
    def __init__(
        self,
        system: KernelClient,
        clock: Clock,
        transport: Transport,
        feeds: Sequence[Feed],
        policy: HostPolicy,
    ) -> None:
        self._system = system
        self._clock = clock
        self._transport = transport
        self._feeds = tuple(feeds)
        self._policy = policy
        self._last_day: date | None = None
        self._etags: dict[str, str] = {}

    def run_pass(self, *, idle: bool) -> PassReport:
        """One pass, if it is due. A feed that is refused does not stop the others."""
        if not _switch_on(self._system):
            return PassReport(ran=False, why="off")
        if not idle:
            return PassReport(ran=False, why="not_idle")
        today = self._clock.now().astimezone(UTC).date()
        if self._last_day == today:
            return PassReport(ran=False, why="already_today")
        self._last_day = today
        reports = tuple(self._read(feed) for feed in self._feeds)
        return PassReport(ran=True, why="read", feeds=reports)

    def _read(self, feed: Feed) -> FeedReport:
        try:
            result = read_feed(
                feed,
                self._transport,
                self._policy,
                etag=self._etags.get(feed.feed_id),
            )
        except EvolveFailure as refusal:
            return FeedReport(feed.feed_id, "refused", refusal.code, None)
        if result.etag is not None:
            self._etags[feed.feed_id] = result.etag
        if result.parsed is None:
            return FeedReport(feed.feed_id, "not_modified", None, None)
        outcome = record(self._system, result.parsed, self._policy, self._clock.now())
        return FeedReport(feed.feed_id, "read", None, outcome)


def _switch_on(system: KernelClient) -> bool:
    """True only for a switch that is on. A damaged value, which `is_on` refuses, counts as off."""
    try:
        return is_on(system, RADAR_SWITCH)
    except EvolveFailure:
        return False
