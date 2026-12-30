"""A work that the person asks for again and again at about the same time: what counts as one, and
when a job could do it (plan §11.5 G1, §12).

Nothing new is watched. The ledger says which task was asked for in the words of an earlier one, and
the observer has written down when each of them ended. The words themselves are read later (`job`),
and only for a routine that this rule has found.

The rule, with its reasons:

- Only tasks that a person began and that ended well. A job repeats its work by itself, and a work
  that does not succeed is no work to be repeated.
- Only the first task of its conversation. "Go on" says something in its conversation and nothing
  without it, however often somebody writes it at nine.
- `DAYS` different days. Three times on one morning is one morning.
- Within `NEAR_MINUTES` on the clock of the person. A clock that goes forward in spring moves the
  day of the person and not their habit, so the times are compared in their time zone.
- On at least `SHARE` of the days on which it was asked for at all. Whoever asks for the same thing
  at all hours has three of them close together by chance.
- The last one is at most `FRESH_DAYS` old. What nobody has asked for since then is over. A habit
  of one weekday has a week and a day.
- Not between `NIGHT`: a job may speak when it is done, and nobody gets one that speaks at night
  without having written that time themselves.
"""

from __future__ import annotations

import os
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from fractions import Fraction
from pathlib import Path
from typing import Final
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import Occasion, asked_by_a_person

DAYS: Final = 3
NEAR_MINUTES: Final = 90
SHARE: Final = Fraction(2, 3)
FRESH_DAYS: Final = 8
NIGHT: Final = (time(23), time(6))
# A job comes at a round time, and not later than the person has usually asked.
STEP_MINUTES: Final = 5
WORKING_DAYS: Final = (1, 2, 3, 4, 5)
EVERY_DAY: Final = (1, 2, 3, 4, 5, 6, 7)

# Why the same words are no routine, from the first question to the last.
FEW: Final = "few"
CHANCE: Final = "chance"
OVER: Final = "over"
AT_NIGHT: Final = "night"


@dataclass(frozen=True, slots=True)
class Routine:
    """The occasions of a routine and the time at which a job would come."""

    occasions: tuple[Occasion, ...]
    # So many different days.
    days: int
    at: time
    # Monday is 1.
    weekdays: tuple[int, ...]
    zone: str

    @property
    def expression(self) -> str:
        """The five fields of cron."""
        if self.weekdays == EVERY_DAY:
            days = "*"
        elif self.weekdays == WORKING_DAYS:
            days = "1-5"
        else:
            days = ",".join(map(str, self.weekdays))
        return f"{self.at.minute} {self.at.hour} * * {days}"


def zone_of(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        raise EvolveFailure("ERR_ZONE", f"{name[:64]} is not a time zone") from None


def zone_here(link: Path = Path("/etc/localtime")) -> str | None:
    """The zone of this computer, or None when it does not say its name."""
    named = os.environ.get("TZ") or os.path.realpath(link).partition("zoneinfo/")[2]
    try:
        return zone_of(named).key
    except EvolveFailure:
        return None


def routines(system: KernelClient, clock: Clock, zone: str) -> list[Routine]:
    """Every routine of the last 30 days, the one with most days first."""
    here = zone_of(zone)
    found = [
        one
        for occasions in asked_by_a_person(system, clock)
        if isinstance(one := routine_in(occasions, here, clock.now()), Routine)
    ]
    return sorted(found, key=lambda one: (-one.days, -one.occasions[-1].seq))


def began(one: Occasion) -> datetime:
    """When the person asked. The record has the end, and how long it took."""
    ended = datetime.fromisoformat(one.ended_utc)
    return ended - timedelta(milliseconds=one.wall_ms or 0)


def routine_in(occasions: Sequence[Occasion], zone: ZoneInfo, now: datetime) -> Routine | str:
    """The routine in tasks that were asked for in the same words, or why there is none."""
    asked = sorted((began(one).astimezone(zone), one.seq, one) for one in occasions)
    all_days = {at.date() for at, _, _ in asked}
    if len(all_days) < DAYS:
        return FEW
    near = _closest([(at, one) for at, _, one in asked])
    days = {at.date() for at, _ in near}
    if len(days) < DAYS or Fraction(len(days), len(all_days)) < SHARE:
        return CHANCE
    if now - near[-1][0].astimezone(UTC) > timedelta(days=FRESH_DAYS):
        return OVER
    at = _usual([at for at, _ in near])
    if at >= NIGHT[0] or at < NIGHT[1]:
        return AT_NIGHT
    return Routine(
        occasions=tuple(one for _, one in near),
        days=len(days),
        at=at,
        weekdays=_weekdays(days),
        zone=zone.key,
    )


type _Asked = list[tuple[datetime, Occasion]]


def _closest(asked: _Asked) -> _Asked:
    """The ones within `NEAR_MINUTES` of the clock that lie on most days, in the order of time."""
    by_clock = sorted(asked, key=lambda one: (_minute(one[0]), one[0]))
    groups = [
        [one for one in by_clock[n:] if _minute(one[0]) - _minute(first) <= NEAR_MINUTES]
        for n, (first, _) in enumerate(by_clock)
    ]
    most = max(groups, key=lambda group: len({at.date() for at, _ in group}))
    return sorted(most, key=lambda one: one[0])


def _usual(times: Sequence[datetime]) -> time:
    """The one in the middle of the first of each day, rounded down."""
    first: defaultdict[date, int] = defaultdict(lambda: 24 * 60)
    for at in times:
        first[at.date()] = min(first[at.date()], _minute(at))
    minutes = sorted(first.values())
    middle = minutes[(len(minutes) - 1) // 2]
    return time(*divmod(middle - middle % STEP_MINUTES, 60))


def _weekdays(days: set[date]) -> tuple[int, ...]:
    """One or two weekdays stay these. From three on it is what a person calls every working day,
    or every day."""
    seen = tuple(sorted({day.isoweekday() for day in days}))
    if len(seen) < DAYS:
        return seen
    return WORKING_DAYS if set(seen) <= set(WORKING_DAYS) else EVERY_DAY


def _minute(at: datetime) -> int:
    return at.hour * 60 + at.minute
