"""Date helpers for billing periods. Dates are ISO strings such as 2026-03-31."""

from datetime import date


def days_between(start: str, end: str) -> int:
    first = date.fromisoformat(start)
    last = date.fromisoformat(end)
    return last.day - first.day
