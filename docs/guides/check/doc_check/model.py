"""The plain records of the documentation check."""

from __future__ import annotations

from dataclasses import dataclass

SHELL = frozenset({"bash", "sh"})
SCRIPT = frozenset({"ts", "typescript", "py", "python"})
DATA = frozenset({"json", "toml"})
CHECKED = SHELL | SCRIPT | DATA


TEXT = "text"


def ends_for(language: str) -> frozenset[str]:
    """The ends that a block of this language may have. Empty for a language that is not checked.

    A `shows` block is the output that a run block must show, so every checked language may have one,
    and a plain text block may have one: it holds output, not prose.
    """
    if language == TEXT:
        return frozenset({"shows"})
    if language in SHELL:
        return frozenset({"run", "help", "reason", "shows"})
    if language in SCRIPT:
        return frozenset({"run", "reason", "shows"})
    if language in DATA:
        return frozenset({"parse", "schema", "reason", "shows"})
    return frozenset()


@dataclass(frozen=True)
class Block:
    """A code block with a checked language. `kind` is its end, `arg` what the end needs.

    A run block that is followed by a `shows` block carries that block's text in `shows`, with its
    language in `shows_language`: the output of the run must show those lines, or the JSON part of them.
    """

    path: str
    line: int
    language: str
    body: str
    kind: str
    arg: str = ""
    shows: str | None = None
    shows_language: str = TEXT


@dataclass(frozen=True)
class Problem:
    path: str
    line: int
    text: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.text}"
