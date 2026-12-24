"""The one error of this package."""

from __future__ import annotations


class EvolveFailure(Exception):
    """`code` is for programs and the message is for a person."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
