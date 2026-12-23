"""The one error type of the arena."""

from __future__ import annotations


class ArenaError(Exception):
    """A refused input or step. The code is stable; the message names the problem, not a secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
