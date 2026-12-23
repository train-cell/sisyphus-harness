"""Moments in a header: with a zone, or a whole day."""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from typing import Final

from harness_memory.errors import MemoryFailure

_DAY: Final = re.compile(r"\d{4}-\d{2}-\d{2}\Z", re.ASCII)
# Working notes end by themselves after a week (H7), unless they are pinned.
WORKING_DAYS: Final = 7


def text_of(moment: datetime) -> str:
    """The form that the contracts use: UTC with milliseconds."""
    utc = moment.astimezone(UTC)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{utc.microsecond // 1000:03d}Z"


def moment_of(name: str, text: str, *, is_end: bool = False) -> datetime:
    """The moment that a member names. A bare day starts at its first second in UTC, and as an end
    it still belongs to the time: the end is the start of the next day."""
    try:
        if _DAY.match(text):
            day = datetime.combine(date.fromisoformat(text), datetime.min.time(), UTC)
            return day + timedelta(days=1) if is_end else day
        moment = datetime.fromisoformat(text)
        if moment.tzinfo is None:
            raise ValueError
        return moment.astimezone(UTC)
    except (ValueError, OverflowError):
        raise MemoryFailure(
            "ERR_NOTE_MEMBER",
            f"{name} is a day (2026-12-31) or a moment with its zone (…T10:00:00Z)",
        ) from None


def working_end(start: datetime) -> datetime:
    return start + timedelta(days=WORKING_DAYS)
