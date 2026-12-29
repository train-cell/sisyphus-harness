"""The plain records of the documentation check."""

from __future__ import annotations

from dataclasses import dataclass

SHELL = frozenset({"bash", "sh", "shell", "zsh", "console"})
PYTHON = frozenset({"py", "python"})
JAVASCRIPT = frozenset({"js", "javascript", "mjs"})
SCRIPT = frozenset({"ts", "typescript"}) | JAVASCRIPT | PYTHON
DATA = frozenset({"json", "toml"})
CHECKED = SHELL | SCRIPT | DATA
TEXT = "text"
# What the guides show and nothing here looks at. Every other language is an error.
SHOWN = frozenset({"", TEXT, "mermaid", "markdown", "css", "diff", "rust", "sql"})
# The ends of a block that is read and compared, and never run.
COMPARED = frozenset({"help", "parse", "schema"})


def ends_for(language: str) -> frozenset[str]:
    """The ends that a block of this language may have. Empty for a language that is not checked.

    A `shows` block is the output that a run block must show, so every checked language may have
    one, and a plain text block may have one: it holds output, not prose.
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
    language in `shows_language`: the output of the run must show those lines, or that JSON.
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
class Outside:
    """The end of a block whose file nobody may mark: a program writes the file, or it is protected.

    It counts for each block of `path` in this language that begins with `starts`.
    """

    path: str
    language: str
    starts: str
    end: str

    def fits(self, path: str, language: str, body: str) -> bool:
        return (path, language) == (self.path, self.language) and body.startswith(self.starts)


@dataclass(frozen=True)
class Problem:
    path: str
    line: int
    text: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.text}"
