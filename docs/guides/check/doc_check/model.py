"""The plain records of the documentation check."""

from __future__ import annotations

from dataclasses import dataclass

SHELL = frozenset({"bash", "sh"})
SCRIPT = frozenset({"ts", "typescript", "py", "python"})
DATA = frozenset({"json", "toml"})
CHECKED = SHELL | SCRIPT | DATA


def ends_for(language: str) -> frozenset[str]:
    """The ends that a block of this language may have. Empty for a language that is not checked."""
    if language in SHELL:
        return frozenset({"run", "help", "reason"})
    if language in SCRIPT:
        return frozenset({"run", "reason"})
    if language in DATA:
        return frozenset({"parse", "schema", "reason"})
    return frozenset()


@dataclass(frozen=True)
class Block:
    """A code block with a checked language. `kind` is its end, `arg` what the end needs."""

    path: str
    line: int
    language: str
    body: str
    kind: str
    arg: str = ""


@dataclass(frozen=True)
class Problem:
    path: str
    line: int
    text: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.text}"
