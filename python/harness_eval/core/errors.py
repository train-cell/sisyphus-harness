"""Why there is no finding about a change of the core. It never means that the change is bad."""

from __future__ import annotations


class CoreError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
