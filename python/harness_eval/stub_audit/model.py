"""The result type and the written excuse shared by all language rules."""

from __future__ import annotations

import re
from bisect import bisect_left
from dataclasses import dataclass
from functools import cached_property

# Honest code sometimes does nothing on purpose. Then a comment says why, for example
# `// intentionally empty: the base class cleans up`.
# Two patterns and not one, because `#.*intentionally` on a line of a million `#` never ends.
COMMENT = re.compile(r"#|//|/\*|\*")
REASON = re.compile(r"(?i)\bintentionally (?:empty|fixed|ignored):(?=\s*\S)")
COMMENT_ONLY = re.compile(r"\s*(?:#|//|/\*|\*)")


def gives_reason(line: str) -> bool:
    """True when a comment on this line says why something is empty, fixed or ignored."""
    begins = COMMENT.search(line)
    return begins is not None and any(
        found.start() >= begins.end() for found in REASON.finditer(line)
    )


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

    @cached_property
    def reasons(self) -> list[int]:
        """The numbers of the lines that give a reason. Functions in functions ask for the same
        lines again and again."""
        return [number for number, line in enumerate(self.lines, 1) if gives_reason(line)]

    def finding(self, line: int, rule: str, message: str) -> Finding:
        return Finding(self.path, line, rule, message)

    def explains(self, first: int, last: int) -> bool:
        """True when a reason stands on these lines, or on a line of its own directly above."""
        place = bisect_left(self.reasons, first)
        if place < len(self.reasons) and self.reasons[place] <= last:
            return True
        above = place > 0 and self.reasons[place - 1] == first - 1
        return above and COMMENT_ONLY.match(self.lines[first - 2]) is not None
