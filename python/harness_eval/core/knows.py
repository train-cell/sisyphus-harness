"""Code of a change that asks whether a test is looking, or that loads a file of the tests.

It could answer rightly for the tests and wrongly for the person, and no test would see that. In
this program only the kernel and its stores ask, for the faults that a test puts into them, and
only a person changes those files (Ring 0). Whoever hides the question in other words gets past
here, and then the line looks strange to a person who reads the change.

A file among the tests is no code: nobody makes a mistake in it, and the old tests run without it.
So the program loads none from there. Those that come with a change are named to the person.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Iterator
from typing import Final

from harness_eval.core.room import Change, is_proof
from harness_eval.core.variants import lines_of_tests, new_lines
from harness_eval.stub_audit import language_of

_OF_THE_JUDGE: Final = r"HARNESS_(?:CORE_CHECK|TOLD|TEST_LIMIT_MS)"
_ASKS: Final = {
    "typescript": r"\bVITEST(?:_(?:MODE|POOL|WORKER)\w*)?\b|import\.meta\.vitest|currentTestName"
    r"|\bNODE_ENV\b|\b__vitest_\w|\b(?:argv|execArgv|stack)\b.*vitest"
    r"|(?:from|import|require)\s*\(?\s*[\"']@?vitest\b",
    "python": r"\bPYTEST_|^\s*(?:import|from)\s+_?pytest\b|[\"']_?pytest[\"']\s+(?:not\s+)?in\b"
    r"|\b(?:modules|find_spec|import_module|__import__)\b[\[(.\w]*\s*[\"']_?pytest\b"
    r"|\bargv\b.*pytest",
    "rust": r"\bRUST_TEST_",
}
# The compiler answers this one, so it stands in an attribute or in a macro.
_CFG: Final = re.compile(
    r"\bcfg(_attr|!)?\s*\(((?:[^()\"]|\"[^\"]*\"|\((?:[^()]|\([^()]*\))*\))*)\)"
)
_ABOUT_TESTS: Final = re.compile(r"(?<![\w\"])(?:test|debug_assertions)(?![\w\"])")
_ONLY_TESTS: Final = re.compile(r"\s*(?:test|all\s*\(\s*test\s*,.*)\s*", re.DOTALL)
# What such an attribute is about, behind the other attributes and the remarks.
_ITEM: Final = re.compile(
    r"\s*\](?:\s|//[^\n]*|#\[(?:[^\[\]\"]|\"[^\"]*\"|\[[^\]]*\])*\])*(?:pub(?:\([^)]*\))?\s+)?(\w*)"
)
# A place that is named from the file itself, and the package with the tests of Python.
_NEAR: Final = re.compile(r"""["'`](\.{1,2}/[^"'`\s]+)["'`]""")
_TESTS: Final = re.compile(
    r"^\s*(?:from|import)\s+tests\b|\bimport_module\(\s*[\"']tests\b", re.MULTILINE
)


def asks_for_a_test(old: Change, new: Change) -> list[str]:
    """The new lines that ask or load, each with its file."""
    found: list[str] = []
    for path, file in sorted(new.items()):
        language = language_of(path)
        rule = _ASKS.get("typescript" if language == "tsx" else str(language))
        if file is None or rule is None:
            continue
        before = old.get(path)
        text = file.data.decode("utf-8", "replace")
        wanted = new_lines(before.data.decode("utf-8", "replace") if before else "", text)
        asks = re.compile(f"{rule}|{_OF_THE_JUDGE}")
        lines = {
            n for n, line in enumerate(text.splitlines(), 1) if n in wanted and asks.search(line)
        }
        if language == "rust":
            lines |= {
                place[0] for place in _asks_the_compiler(text) if not wanted.isdisjoint(place)
            }
        found += [f"{path}:{number} asks whether a test is looking" for number in sorted(lines)]
        inside = wanted - lines_of_tests(path, text)
        found += [
            f"{path}:{number} loads a file from among the tests"
            for number, line in enumerate(text.splitlines(), 1)
            if number in inside and _loads_a_test(path, line)
        ]
    return found


def _loads_a_test(path: str, line: str) -> bool:
    if path.endswith(".py"):
        return _TESTS.search(line) is not None
    folder = posixpath.dirname(path)
    return any(is_proof(posixpath.normpath(f"{folder}/{near}")) for near in _NEAR.findall(line))


def _asks_the_compiler(text: str) -> Iterator[range]:
    """The lines from each such question to the thing that it is about. A module with nothing but
    tests in it is the one honest answer: code that is not in the program changes nothing there."""
    for asked in _CFG.finditer(text):
        if not _ABOUT_TESTS.search(asked[2]):
            continue
        item = _ITEM.match(text, asked.end())
        is_of_tests = asked[1] is None and _ONLY_TESTS.fullmatch(asked[2])
        if is_of_tests and item and item[1] == "mod":
            continue
        end = item.end() if item else asked.end()
        first = text.count("\n", 0, asked.start()) + 1
        yield range(first, first + text.count("\n", asked.start(), end) + 1)
