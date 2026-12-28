"""Small mistakes in the new lines that an old test notices.

A change can move code, or write it in another form. What the code does there was known before, and
the old tests ask about it. So the new ones have no reason to, and such a mistake says nothing about
them: it leaves the count, and is neither for them nor against them. Whoever moves much code hides
nothing new behind it, because what no old test knows stays in the count.

The old tests are those of the base, byte for byte. One of them counts only when it has passed each
time on the right code in other words, which comes among the mistakes in an order drawn by lot: code
that breaks by itself, as soon as it was started twice, would hide everything otherwise. Only a test
that has begun and then failed has noticed something. Few files are asked, and not for long: a
mistake that nobody was asked about stays.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any, Final

from harness_eval.core.lot import by_lot, of_a_mistake
from harness_eval.core.person import Hides
from harness_eval.core.room import Change
from harness_eval.core.tests import LEFT_OUT, PASSED, RUST, Results, file_of, language_of

MOST_FILES: Final = 6
MOST_S: Final = 1200.0
_MADE: Final = re.compile(
    r"\b(?:class|const|def|enum|fn|function|interface|struct|trait|type)\s+([^\W\d]\w{3,})"
)
# A name of the file itself says more than all names in it.
_BY_THE_FILE: Final = 1000

# The tests of these files on this code.
type Asks = Callable[[Change, Collection[str]], Results]


@dataclass
class Known:
    """How many mistakes left the count, and the files with the old tests that noticed them."""

    mistakes: int = 0
    test_files: set[str] = field(default_factory=set)
    not_asked: int = 0

    def answer(self, hide: Hides) -> dict[str, Any]:
        return {"mistakes": self.mistakes, "test_files": sorted(map(hide, self.test_files))}

    def told(self) -> list[str]:
        if not self.not_asked:
            return []
        many = f"{self.not_asked} of these were asked about"
        return [f"the time of the old tests was over before {many}"]


def near(code: Mapping[str, str], tests: Mapping[str, str]) -> list[str]:
    """A few of these old test files, first those that name most of the changed code. Both are
    texts by their paths."""
    found: dict[str, int] = {}
    for path, text in code.items():
        by_file = _names(path)
        made = set(_MADE.findall(text))
        for test, words in tests.items():
            if by_file is None or not test.startswith(_below(path)):
                continue
            count = len(made & set(re.findall(r"\w+", words)))
            count += _BY_THE_FILE * bool(by_file.search(words))
            if count:
                found[test] = found.get(test, 0) + count
    return sorted(found, key=lambda test: (-found[test], test))[:MOST_FILES]


def _below(path: str) -> str:
    """The folder with the tests of the package that this file belongs to."""
    top, package, *_ = f"{path}/".split("/")
    return f"python/tests/{package}/" if top == "python" else f"{top}/{package}/"


def _names(path: str) -> re.Pattern[str] | None:
    """How a test names this file."""
    place = PurePosixPath(path)
    name = re.escape(place.stem)
    if place.suffix == ".py":
        *above, _ = place.with_suffix("").parts[1:]
        module = re.escape(".".join(above))
        return re.compile(
            rf"\b{module}\.{name}\b|\bfrom {module} import (?:\([^)]*|[^\n]*)\b{name}\b"
        )
    if place.suffix in (".ts", ".tsx"):
        return re.compile(rf"""["'][^"'\n]*/{name}\.(?:tsx?|js)["']""")
    return re.compile(rf"::{name}\b") if place.suffix == ".rs" else None


def leave_the_count(
    asks: Asks,
    files: Sequence[str],
    right: Change,
    mistakes: Mapping[str, Change],
    limit_s: float,
) -> tuple[Known, set[str]]:
    """Which of these mistakes, by their names, an old test in these files notices."""
    known, gone = Known(), set[str]()
    if not files or not mistakes:
        return known, gone
    end = time.monotonic() + min(limit_s, MOST_S)
    said: dict[str, Results] = {}
    steady: set[str] | None = None
    for what in by_lot(mistakes):
        if what is not None:
            if time.monotonic() <= end:
                said[what] = of_a_mistake(lambda code: asks(code, files), mistakes[what])
            continue
        works = {name for name, how in asks(right, files).items() if how == PASSED}
        steady = works if steady is None else steady & works
        if not steady:
            return known, gone
    known.not_asked = len(mistakes) - len(said)
    for what, found in said.items():
        noticed = {
            name for name in steady or () if found.get(name, PASSED) not in (PASSED, LEFT_OUT)
        }
        if noticed:
            gone.add(what)
            known.mistakes += 1
            known.test_files |= {file_of(name) for name in noticed}
    return known, gone


def is_old_test(path: str) -> bool:
    """A file with nothing but tests. In Rust a file of the code can hold some too."""
    language = language_of(path)
    return language is not None and (language != RUST or "/tests/" in path)
