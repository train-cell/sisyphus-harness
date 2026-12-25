"""When the radar reads (plan §10.2, §16.3).

Each feed is read once a day in UTC, and only when three things hold: the switch `evolve.radar` is
on, the kill switch lets evolution run, and the kernel says that the computer has room for work in
the background: nobody waits for a run, and neither memory, load, battery nor heat speak against it.
A damaged switch counts as off. Off is the default, so nothing is read until the owner switches it
on. A feed that could not be read is tried again after an hour, and not only on the next day.

The day of each feed and its ETag stand in `evals/radar.json`. When that file is gone or damaged the
feeds are read once more, and no card becomes two (see cards.py). A try is noted before anybody is
asked, so a pass that is killed, or that cannot write, does not ask the public pages again and
again. Two passes never work at once: the second one leaves the reading to the first.
"""

from __future__ import annotations

import fcntl
import json
import os
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.journal import write_atomically
from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock, utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.cards import Outcome, record
from harness_evolve.radar.dates import parse_when
from harness_evolve.radar.http import Transport
from harness_evolve.radar.reader import read_feed
from harness_evolve.radar.sources import Feed
from harness_evolve.switches import is_on

RADAR_SWITCH: Final = "evolve.radar"
KEPT: Final = "evals/radar.json"
AGAIN_AFTER: Final = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class FeedReport:
    feed_id: str
    # One of: read, not_modified, refused, already_today, waits.
    status: str
    # The refusal code when the feed was refused, otherwise None.
    code: str | None = None
    outcome: Outcome | None = None


@dataclass(frozen=True, slots=True)
class PassReport:
    ran: bool
    # One of: read, off, kill_switch, not_idle, at_work, already_today, waits.
    why: str
    # What the computer is needed for, in the words of the kernel.
    waits_for: tuple[str, ...] = ()
    feeds: tuple[FeedReport, ...] = field(default_factory=tuple)


class Radar:
    def __init__(
        self,
        system: KernelClient,
        home: Path,
        clock: Clock,
        transport: Transport,
        feeds: Sequence[Feed],
        policy: HostPolicy,
    ) -> None:
        self._system = system
        self._kept = home / KEPT
        self._clock = clock
        self._transport = transport
        self._feeds = tuple(feeds)
        self._policy = policy

    def run_pass(self) -> PassReport:
        """One pass over the feeds that are due. One that is refused does not stop the others."""
        if not self._is_on():
            return PassReport(ran=False, why="off")
        if not self._system.call("guards.killswitch_status")["evolution_enabled"]:
            return PassReport(ran=False, why="kill_switch")
        needed = self._system.call("kernel.resource_status")["machine"]["background_waits_for"]
        if needed:
            return PassReport(ran=False, why="not_idle", waits_for=tuple(needed))
        with _alone(self._kept.parent) as is_alone:
            if not is_alone:
                return PassReport(ran=False, why="at_work")
            reports = tuple(self._turn(feed) for feed in self._feeds)
        tried = [one for one in reports if one.status not in ("already_today", "waits")]
        if tried:
            return PassReport(ran=True, why="read", feeds=reports)
        waits = any(one.status == "waits" for one in reports)
        return PassReport(ran=False, why="waits" if waits else "already_today", feeds=reports)

    def _is_on(self) -> bool:
        """A damaged value of the switch counts as off."""
        try:
            return is_on(self._system, RADAR_SWITCH)
        except EvolveFailure:
            return False

    def _turn(self, feed: Feed) -> FeedReport:
        now, kept = self._clock.now(), self._read_kept()
        last = kept.get(feed.feed_id, {})
        read_at, tried_at = _moment(last, "read_at"), _moment(last, "tried_at")
        if read_at is not None and read_at.date() == now.date():
            return FeedReport(feed.feed_id, "already_today")
        # A clock that was set back must not make it wait for the time that it had before.
        if tried_at is not None and timedelta(0) <= now - tried_at < AGAIN_AFTER:
            return FeedReport(feed.feed_id, "waits")
        etag = last.get("etag") if isinstance(last.get("etag"), str) else None
        self._keep(feed, {**last, "tried_at": utc_text(now)})
        try:
            result = read_feed(feed, self._transport, self._policy, etag=etag)
        except EvolveFailure as refusal:
            return FeedReport(feed.feed_id, "refused", refusal.code)
        if result.parsed is None:
            self._keep(feed, {"read_at": utc_text(now), "etag": etag})
            return FeedReport(feed.feed_id, "not_modified")
        outcome = record(self._system, result.parsed, feed, self._policy, now)
        # When the kernel has refused a card the whole feed is wanted again, and not only its news.
        mark = None if outcome.refused else result.etag
        self._keep(feed, {"read_at": utc_text(now), "etag": mark})
        return FeedReport(feed.feed_id, "read", outcome=outcome)

    def _read_kept(self) -> dict[str, dict[str, Any]]:
        try:
            found = json.loads(self._kept.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            # intentionally ignored: then every feed is read once more, and no card becomes two.
            return {}
        if not isinstance(found, dict):
            return {}
        return {name: one for name, one in found.items() if isinstance(one, dict)}

    def _keep(self, feed: Feed, what: dict[str, Any]) -> None:
        kept = {**self._read_kept(), feed.feed_id: what}
        write_atomically(self._kept, json.dumps(kept, indent=1, sort_keys=True))


@contextmanager
def _alone(folder: Path) -> Iterator[bool]:
    """Whether no other pass works now. The lock is on the folder, so there is no file that could be
    left over, and it ends with the program, however that ends."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        yield _is_locked_by_us(handle)
    finally:
        os.close(handle)


def _is_locked_by_us(handle: int) -> bool:
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def _moment(last: dict[str, Any], name: str) -> datetime | None:
    value = last.get(name)
    return parse_when(value) if isinstance(value, str) else None
