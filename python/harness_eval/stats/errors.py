"""The one error type of the statistics."""

from __future__ import annotations


class StatsError(Exception):
    """Rows or a plan that contradict themselves. There is no result then, not even a partial one.
    The code is stable."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
