"""Find stand-ins in tests: a function, an object or a class in the place of a part of the program.

A green test over a stand-in says nothing about the program that people start. So a test starts the
real thing, and where that cannot be done a comment beside the stand-in says why:
`stands in: <why>` (docs/guides/REAL-TESTS.md). A smaller number, such as a shorter time limit, is
the real thing with another setting and needs no comment.

`watches: <what>` is the word for a wrapper that hands everything to the real thing and gives back
its answer, so that a test can see it or do something at that moment. It is counted apart.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from pathlib import Path

from harness_dev.doubles_ours import Ours, ours_in

# Kinds, from the most to the least harm.
OURS = "ours"  # A part of this project is replaced.
OUTSIDE = "outside"  # Something that is not of this project is replaced.
LIMIT = "limit"  # Only a number is another one.

TESTS = re.compile(
    r"(?:packages/[^/]+/test/|apps/[^/]+/(?:test|e2e)/|python/tests/|scripts/tests/)"
    r".*\.(?:[mc]?[tj]s|tsx|py)|(?:.*/)?conftest\.py|crates/[^/]+/(?:src|tests)/.*\.rs"
)
PRETENDS = re.compile(
    r"_?(?:(?:start|make|new|an?|the|some)_?)?"
    r"(?:[Ff]ake|[Ss]tub|[Mm]ock|[Dd]ummy|[Pp]retend|[Ss]tand_?[Ii]n)(?:[A-Z_\d]\w*)?"
)
REASON = re.compile(r"(?i)\b(stands in|watches):\s*(\S.*)")
COMMENT = re.compile(r"\s*(?:#|//|/\*|\*|\"\"\")")
TRAILING = re.compile(r"(?:\s#|//|/\*)")
# "stands in: x" says nothing. A reason is a small sentence, and some of its words name something.
FEWEST_WORDS, FEWEST_NAMING = 4, 2
WORD = re.compile(r"[^\W\d_]{2,}")
EMPTY = """a an and any are as be because but by double fake for from has here in is it its later
mock need needed needs no not of on one only or our real reason so some something stand stands stub
test tests that the there thing things this to use used was we which with"""
EMPTY_WORDS = frozenset(EMPTY.split())
# Whoever writes this has no reason yet.
PROMISES = frozenset({"todo", "fixme", "tbd", "xxx"})


@dataclass(frozen=True)
class Double:
    path: str
    line: int
    # The last line of the statement that it belongs to.
    last: int
    form: str
    kind: str
    what: str
    # Where else a reason can stand: where the function or the object begins that it belongs to, or
    # where it is used.
    outer: tuple[int, ...]
    # It can hand something on, so it may say `watches`.
    asks: bool = True
    reason: str | None = None
    # The real thing does the work, and somebody listens.
    only_watches: bool = False

    @property
    def is_open(self) -> bool:
        return self.kind != LIMIT and self.reason is None

    def render(self) -> str:
        why = self.reason or ("a smaller number" if self.kind == LIMIT else "no `stands in: <why>`")
        return f"{self.path}:{self.line}: {self.kind}: {self.form}: {self.what}: {why}"


@dataclass
class TestFile:
    """One test file while it is being read."""

    path: str
    lines: list[str]
    found: list[Double] = field(default_factory=list)

    def add(
        self,
        lines: tuple[int, int],
        form: str,
        kind: str,
        what: str,
        *,
        outer: tuple[int, ...] = (),
        asks: bool = True,
    ) -> None:
        """`lines` are the first and the last one."""
        said = " ".join(what.split())[:90]
        self.found.append(Double(self.path, *lines, form, kind, said, outer, asks))

    def explained(self) -> list[Double]:
        """The stand-ins with the reasons that stand beside them. One reason holds for lines that
        follow each other without a gap, because several of them often make one stand-in."""
        spans = {(double.line, double.last) for double in self.found}
        return [self._with_reason(double, spans) for double in sorted(self.found, key=_place)]

    def _with_reason(self, double: Double, spans: set[tuple[int, int]]) -> Double:
        places = (self._reason_at(line, spans) for line in (double.line, *double.outer))
        for word, reason in (found for found in places if found is not None):
            # Whoever has the answer ready does not watch, whatever the comment says.
            if word == "watches" and not double.asks:
                continue
            return replace(double, reason=reason, only_watches=word == "watches")
        return double

    def _reason_at(self, line: int, spans: set[tuple[int, int]]) -> tuple[str, str] | None:
        own = self._comment(line, trailing=True)
        if own is not None:
            return own
        above = line - 1
        while above >= 1:
            text = self.lines[above - 1]
            if COMMENT.match(text):
                found = self._comment(above, trailing=False)
                if found is not None:
                    return found
                above -= 1
                continue
            neighbour = next((first for first, last in spans if last == above and first < line), 0)
            if neighbour == 0:
                return None
            found = self._comment(neighbour, trailing=True)
            if found is not None:
                return found
            above = neighbour - 1
        return None

    def _comment(self, line: int, *, trailing: bool) -> tuple[str, str] | None:
        text = self.lines[line - 1]
        found = REASON.search(text)
        if found is None:
            return None
        if trailing and not TRAILING.search(text[: found.start()]):
            return None
        why = found.group(2).rstrip("*/ ").rstrip('"')
        return (found.group(1).lower(), why) if _is_reason(why) else None


def _is_reason(why: str) -> bool:
    """A long reason goes on in the next line of the comment, so its first line is enough."""
    words = {word.casefold() for word in WORD.findall(why)}
    if words & PROMISES:
        return False
    naming = {word for word in words - EMPTY_WORDS if len(word) > 2}
    return len(why.split()) >= FEWEST_WORDS and len(naming) >= FEWEST_NAMING


def _place(double: Double) -> tuple[int, int]:
    return double.line, double.last


Rules = Callable[[TestFile, str, Ours], None]


NOTHING = Ours()


def doubles_in(path: str, text: str, ours: Ours = NOTHING) -> list[Double]:
    """Every stand-in of one test file, in the order of the text."""
    from harness_dev import doubles_python, doubles_rust, doubles_typescript

    rules: dict[str, Rules] = {"py": doubles_python.read, "rs": doubles_rust.read}
    file = TestFile(path, text.splitlines())
    rules.get(path.rpartition(".")[2], doubles_typescript.read)(file, text, ours)
    return file.explained()


# Tests that are still to be made real, and who does it. A line here is a debt and no reason. It
# has to go as soon as nothing is left below its path.
LATER: dict[str, str] = {
    "python/tests/harness_eval/ability/": "the branch of M4.2 changes these files now",
    "packages/cli/test/bench-model": "the branch of M4.2 changes these files now",
    "packages/runtime/test/support/made-up.ts": "only the tests of the learning use it",
    "packages/runtime/test/learning/": "their commands do not go through the sandbox of the kernel",
}


def split_later(
    found: Iterable[Double], later: dict[str, str]
) -> tuple[list[Double], list[Double], list[str]]:
    """What is wrong now, what is a known debt, and the lines of the list that nothing needs."""
    wrong: list[Double] = []
    debt: list[Double] = []
    needed = set()
    for double in found:
        if not double.is_open:
            continue
        line = next((path for path in later if double.path.startswith(path)), None)
        needed.add(line)
        (wrong if line is None else debt).append(double)
    return wrong, debt, [path for path in later if path not in needed]


def test_files(names: Iterable[str]) -> list[str]:
    return [name for name in names if TESTS.fullmatch(name)]


def doubles_of(root: Path, names: Iterable[str], everything: Iterable[str]) -> list[Double]:
    """The stand-ins in the tests among `names`. `everything` says what is ours."""
    ours = ours_in(root, everything)
    return [
        double
        for name in test_files(names)
        for double in doubles_in(name, (root / name).read_text(encoding="utf-8"), ours)
    ]
