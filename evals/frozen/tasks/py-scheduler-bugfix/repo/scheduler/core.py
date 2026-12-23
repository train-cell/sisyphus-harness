"""Decides which jobs are due."""

from datetime import datetime, timedelta


def is_due(last_run: datetime, every_minutes: int, now: datetime) -> bool:
    """A job is due once every_minutes have passed since its last run."""
    return now - last_run > timedelta(minutes=every_minutes)
