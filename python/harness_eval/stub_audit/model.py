"""The result type and the written excuse shared by all language rules."""

from __future__ import annotations

import re
from dataclasses import dataclass

# Honest code sometimes does nothing on purpose. Then a comment says why, for example
# `// intentionally empty: the base class cleans up`.
REASON = re.compile(r"(?i)(?:#|//|/\*|\*).*\bintentionally (?:empty|fixed|ignored):\s*\S+")
COMMENT_ONLY = re.compile(r"^\s*(?:#|//|/\*|\*)")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    rule: str
    message: str

    def render(self) -> str:
        return f"{self.path}:{self.line}: {self.rule}: {self.message}"


@dataclass(frozen=True)
class Source:
    """One file while it is being read."""

    path: str
    lines: tuple[str, ...]
    in_test: bool

    def finding(self, line: int, rule: str, message: str) -> Finding:
        return Finding(self.path, line, rule, message)

    def explains(self, first: int, last: int) -> bool:
        """True when a reason stands on these lines, or on a line of its own directly above."""
        above = self.lines[first - 2] if first > 1 else ""
        inside = self.lines[first - 1 : last]
        if COMMENT_ONLY.match(above) and REASON.search(above):
            return True
        return any(REASON.search(line) for line in inside)
