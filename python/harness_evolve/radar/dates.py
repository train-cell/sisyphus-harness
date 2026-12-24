"""The dates that feeds write: ISO 8601, the form of e-mail, and English words."""

from __future__ import annotations

import email.utils
import re
from datetime import UTC, datetime
from typing import Final

_MONTHS: Final = (
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
)
_ISO: Final = re.compile(r"(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)")
_WORDS: Final = re.compile(r"(?<!\w)([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})(?!\d)")


def parse_when(text: str) -> datetime | None:
    """The moment of a date, in UTC. A text that is no date gives None."""
    value = text.strip()
    for read in (datetime.fromisoformat, _in_words, email.utils.parsedate_to_datetime):
        try:
            moment = read(value)
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=UTC)
            return moment.astimezone(UTC)
        except (TypeError, ValueError, OverflowError):
            # intentionally ignored: the next form is tried, and None says that none has fitted.
            continue
    return None


def date_in(line: str) -> str | None:
    """The first date that stands in a line."""
    for form in (_ISO, _WORDS):
        found = form.search(line)
        if found is not None and parse_when(found.group()) is not None:
            return found.group()
    return None


def _in_words(value: str) -> datetime:
    found = _WORDS.fullmatch(value)
    if found is None:
        raise ValueError("no date in words")
    name = found.group(1).lower()
    month = next((at for at, one in enumerate(_MONTHS, 1) if name in (one, one[:3])), 0)
    return datetime(int(found.group(3)), month, int(found.group(2)), tzinfo=UTC)
