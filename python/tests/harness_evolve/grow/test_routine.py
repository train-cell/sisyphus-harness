"""What counts as a work that comes again at about the same time (`grow/routine.py`), and above all
what does not. Each test after the first one holds one guard of the rule."""

from __future__ import annotations

from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.routine import (
    AT_NIGHT,
    CHANCE,
    FEW,
    OVER,
    Routine,
    routine_in,
    zone_here,
    zone_of,
)
from harness_evolve.observe.cases import Occasion

ATHENS = ZoneInfo("Europe/Athens")
# Monday. In Athens the clocks go forward on the Sunday before it, 28 March 2027.
MONDAY = datetime(2027, 4, 5, tzinfo=ATHENS)
NOW = datetime(2027, 4, 9, 12, tzinfo=UTC)
TOOK_MS = 4 * 60_000


def asked(*when: str, zone: ZoneInfo = ATHENS) -> tuple[Occasion, ...]:
    """Tasks that began at these local times, such as `04-05 09:02`, and took four minutes."""
    return tuple(
        Occasion(
            task_id=f"task-{number}",
            run_id=f"run-{number}",
            seq=number,
            conversation=f"talk-{number}",
            request_of="run-1",
            ended_utc=utc_text(
                datetime.strptime(f"2027-{at}", "%Y-%m-%d %H:%M")
                .replace(tzinfo=zone)
                .astimezone(UTC)
                + timedelta(milliseconds=TOOK_MS)
            ),
            project_id="proj",
            code=None,
            tokens=1_000,
            cost_usd=0.0,
            wall_ms=TOOK_MS,
        )
        for number, at in enumerate(when, 1)
    )


def found(occasions: Iterable[Occasion], now: datetime = NOW, zone: ZoneInfo = ATHENS) -> Routine:
    routine = routine_in(tuple(occasions), zone, now)
    assert isinstance(routine, Routine), routine
    return routine


def why(*when: str, now: datetime = NOW) -> str:
    said = routine_in(asked(*when), ATHENS, now)
    assert isinstance(said, str), said
    return said


def test_three_mornings_of_one_week_are_a_routine_of_the_working_days() -> None:
    routine = found(asked("04-05 09:12", "04-06 08:58", "04-08 09:31"))
    # The one in the middle, rounded down, so it is ready when the person usually asks.
    assert routine.expression == "10 9 * * 1-5"
    assert (routine.days, routine.zone) == (3, "Europe/Athens")
    assert [one.seq for one in routine.occasions] == [1, 2, 3]


def test_the_days_are_the_ones_that_were_seen() -> None:
    mondays = asked("03-22 09:00", "03-29 09:00", "04-05 09:00")
    assert found(mondays).expression == "0 9 * * 1"
    two = asked("03-29 09:00", "04-01 09:00", "04-05 09:00", "04-08 09:00")
    assert found(two).expression == "0 9 * * 1,4"
    # Saturday is among them.
    assert found(asked("04-02 09:00", "04-03 09:00", "04-05 09:00")).expression == "0 9 * * *"


def test_three_times_on_two_days_are_no_routine() -> None:
    assert why("04-05 09:00", "04-05 09:20", "04-06 09:00") == FEW


def test_the_same_words_at_all_hours_are_chance() -> None:
    assert why("04-05 09:00", "04-06 13:00", "04-07 18:00") == CHANCE
    # Three of eight days lie close together. The rest does not, so it says nothing.
    days = [f"04-0{day} {hour}:00" for day, hour in enumerate(("07", 10, 12, 14, 16, 18, 20), 1)]
    assert why(*days, "03-31 10:10", "03-30 10:20") == CHANCE
    # Of four days three are enough.
    assert found(asked("04-05 09:00", "04-06 09:10", "04-07 09:20", "04-08 18:00")).days == 3


def test_the_window_is_ninety_minutes_and_not_more() -> None:
    assert found(asked("04-05 09:00", "04-06 09:45", "04-07 10:30")).expression == "45 9 * * 1-5"
    assert why("04-05 09:00", "04-06 09:45", "04-07 10:31") == CHANCE


def test_what_nobody_has_asked_for_since_more_than_a_week_is_over() -> None:
    mornings = ("03-29 09:00", "03-30 09:00", "03-31 09:00")
    # Eight days after the last one, and a minute later.
    last = datetime(2027, 4, 8, 9, 0, tzinfo=ATHENS)
    assert found(asked(*mornings), now=last).days == 3
    assert why(*mornings, now=last + timedelta(minutes=1)) == OVER


@pytest.mark.parametrize(("hour", "is_night"), [("22:59", False), ("23:00", True)])
def test_no_job_comes_at_night(hour: str, is_night: bool) -> None:
    said = routine_in(asked(*(f"04-0{day} {hour}" for day in (5, 6, 7))), ATHENS, NOW)
    assert (said == AT_NIGHT) == is_night
    assert why("04-05 05:59", "04-06 05:59", "04-07 05:59") == AT_NIGHT
    assert found(asked("04-05 06:00", "04-06 06:00", "04-07 06:00")).at.hour == 6


def test_the_clock_of_the_person_counts_and_not_utc() -> None:
    """In the night to 28 March the clocks went forward. For the person it stayed the same time. In
    UTC it moved by an hour, and the four times are more than an hour and a half apart."""
    across = asked("03-25 09:00", "03-26 09:40", "03-30 09:00", "04-01 09:40")
    now = datetime(2027, 4, 2, 12, tzinfo=UTC)
    routine = found(across, now)
    assert (routine.expression, routine.days) == ("0 9 * * 1-5", 4)
    assert found(across, now, ZoneInfo("UTC")).days == 3
    # In another part of the world the same moments lie in the night.
    assert routine_in(across, ZoneInfo("America/New_York"), now) == AT_NIGHT


def test_one_morning_counts_once_also_when_somebody_asks_three_times() -> None:
    routine = found(
        asked("04-05 09:00", "04-06 09:00", "04-07 09:00", "04-07 10:00", "04-07 10:05")
    )
    assert (routine.days, routine.expression) == (3, "0 9 * * 1-5")


def test_the_computer_says_its_zone_or_nobody_guesses_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("TZ", "America/New_York")
    assert zone_here() == "America/New_York"
    monkeypatch.delenv("TZ")
    link = tmp_path / "localtime"
    link.symlink_to("/usr/share/zoneinfo/Europe/Athens")
    assert zone_here(link) == "Europe/Athens"
    assert zone_here(tmp_path / "none") is None


def test_a_zone_that_is_none_is_said() -> None:
    for name in ("Europe/Nowhere", "", "../etc/passwd", "x" * 5_000):
        with pytest.raises(EvolveFailure) as failure:
            zone_of(name)
        assert failure.value.code == "ERR_ZONE"
        assert len(failure.value.message) < 120
