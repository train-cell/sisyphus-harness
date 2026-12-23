"""The error type of the reports."""

from __future__ import annotations


class ReportError(Exception):
    """No report can be made or checked. The code is stable, the message says what is wrong."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
