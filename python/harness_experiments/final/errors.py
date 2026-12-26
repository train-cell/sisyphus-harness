"""The error type of the final report."""

from __future__ import annotations


class FinalError(Exception):
    """The final report cannot be built, checked or planned. The code is stable, the message says
    what is wrong."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
