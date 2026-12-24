"""The error type of the experiments."""

from __future__ import annotations


class ExperimentError(Exception):
    """An experiment cannot begin or go on. The code is stable, the message says what is wrong."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
