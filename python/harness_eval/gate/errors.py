"""What the gate says when it cannot decide at all. Nothing passes then."""

from __future__ import annotations


class GateError(ValueError):
    """`code` is stable, and `detail` is for a person."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail
