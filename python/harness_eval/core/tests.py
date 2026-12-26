"""Runs test files of the repository behind the wall, and says of every test how it went.

A test that fails can have found something, or it can be broken itself: a wrong import, a mistake
in its own text. Only the first one shows a weakness. So a failure of an assertion has a name of its
own.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ElementTree
from collections.abc import Collection
from pathlib import Path
from typing import Any, Final

from harness_eval.core.errors import CoreError
from harness_eval.core.wall import Said, Wall

PASSED, SAYS_NO, BROKEN, LEFT_OUT = "passed", "says no", "broken", "left out"
SCRIPT, PYTHON, RUST = "typescript", "python", "rust"
# Where the programs of the tests look for them (`vitest.config.cts`, `pyproject.toml`).
FILES: Final = {
    SCRIPT: re.compile(r"packages/[^/]+/test/(?:.*/)?[^/]+\.test\.ts"),
    PYTHON: re.compile(r"(?:python|scripts)/tests/(?:.*/)?test_[^/]*\.py"),
    RUST: re.compile(r"crates/([^/]+)/(?:tests/([^/]+)|src/lib)\.rs"),
}
# Such words begin the message of an assertion in Python, and nothing else begins with them.
_PYTHON_ASSERTS: Final = re.compile(r"\s*(?:assert\b|AssertionError\b|Failed: DID NOT RAISE)")
# One about a promise has no class of its own, but the place that has thrown it.
_SCRIPT_ASSERTS: Final = re.compile(
    r"AssertionError\b|(?:(?!\n\s+at ).)*\n\s+at (?:Assertion|Proxy)\.__VITEST_", re.DOTALL
)
# `expect(() => f(x)).toThrow("too long")` says no also when there is no `f` at all.
_SCRIPT_BREAKS: Final = re.compile(
    r"is not (?:a function|a constructor|defined|iterable)|Cannot (?:read|set) propert"
)
_RUST_LINE: Final = re.compile(r"(?m)^test (\S.*?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)")
_RUST_SAID: Final = r"---- {name} stdout ----\n(.*?)(?=\n---- |\nfailures:|\Z)"
# One with words of its own looks like any other panic, so it counts as broken.
_RUST_ASSERTS: Final = re.compile(
    r"panicked at [^\n]*\nassertion (?:`|failed)|\Anote: test did not panic as expected"
)
# A file that nobody could load has no test. This stands in the place of its name.
NOT_LOADED: Final = "(could not be loaded)"
# So many test programs at once. The computer has more to do.
AT_ONCE: Final = 4

Results = dict[str, str]


def language_of(path: str) -> str | None:
    """The language of a test file, or nothing when it is none."""
    return next((name for name, fits in FILES.items() if fits.fullmatch(path)), None)


def run_tests(wall: Wall, tree: Path, files: Collection[str], limit_s: float) -> Results:
    """Every test of these files, by `file::name`. A file about which its program says nothing has
    one broken test."""
    found: Results = {}
    for language, run in ((SCRIPT, _vitest), (PYTHON, _pytest), (RUST, _cargo)):
        chosen = sorted(path for path in files if language_of(path) == language)
        if chosen:
            found |= run(wall, tree, chosen, limit_s)
    ran = {name.split("::", 1)[0] for name in found}
    for path in files:
        if path not in ran:
            found[f"{path}::{NOT_LOADED}"] = BROKEN
    return found


def names_in(wall: Wall, tree: Path, files: Collection[str], limit_s: float) -> set[str]:
    """The tests that these files have, without a start of one. The files are loaded for that, so a
    test counts that the code makes out of a table. Nobody asks a file in Rust: its tests have their
    names in its own text."""
    found: set[str] = set()
    for language, ask in ((SCRIPT, _vitest_names), (PYTHON, _pytest_names)):
        chosen = sorted(path for path in files if language_of(path) == language)
        if chosen:
            found |= ask(wall, tree, chosen, limit_s)
    return found


def _vitest_names(wall: Wall, tree: Path, files: list[str], limit_s: float) -> set[str]:
    report = _report(wall, "names.json")
    words = ["node_modules/vitest/vitest.mjs", "list", "--no-static-parse", f"--json={report}"]
    said = wall.run([str(wall.tools.node), *words, *files], tree, limit_s)
    return {f"{_below(tree, one['file'])}::{one['name']}" for one in _json(report, said)}


def _pytest_names(wall: Wall, tree: Path, files: list[str], limit_s: float) -> set[str]:
    words = ["-m", "pytest", "-o", "addopts=", "-p", "no:cacheprovider", "--collect-only", "-q"]
    more = ["--continue-on-collection-errors", *files]
    said = wall.run([str(wall.tools.python), *words, *more], tree, limit_s)
    wanted = tuple(f"{file}::" for file in files)
    lines = (line for line in said.text.splitlines() if line.startswith(wanted))
    return {plain(line) for line in lines}


def plain(name: str) -> str:
    """`file::Class::test[numbers]` as `run_tests` names it: without the class."""
    file, test = name.split("::", 1)
    if language_of(file) != PYTHON:
        return name
    head, bracket, numbers = test.partition("[")
    return f"{file}::{head.rsplit('::', 1)[-1]}{bracket}{numbers}"


def _worst(found: Results, name: str, outcome: str) -> None:
    """Two tests can have one name, and then a good one hides nothing."""
    order = (BROKEN, SAYS_NO, LEFT_OUT, PASSED)
    found[name] = min(found.get(name, PASSED), outcome, key=order.index)


def _report(wall: Wall, name: str) -> Path:
    place = wall.folder / name
    place.unlink(missing_ok=True)
    return place


def _vitest(wall: Wall, tree: Path, files: list[str], limit_s: float) -> Results:
    report = _report(wall, "vitest.json")
    words = [
        *(str(wall.tools.node), "node_modules/vitest/vitest.mjs", "run"),
        *("--reporter=json", f"--outputFile={report}", f"--maxWorkers={AT_ONCE}"),
        *files,
    ]
    said = wall.run(words, tree, limit_s)
    found: Results = {}
    for file in _json(report, said).get("testResults", []):
        path = _below(tree, file["name"])
        for case in file["assertionResults"]:
            name = " > ".join([*case["ancestorTitles"], case["title"]])
            outcome = {"passed": PASSED, "failed": BROKEN}.get(case["status"], LEFT_OUT)
            told = case.get("failureMessages") or []
            if outcome == BROKEN and told and all(map(_is_script_assertion, told)):
                outcome = SAYS_NO
            _worst(found, f"{path}::{name}", outcome)
        if file["status"] == "failed" and not file["assertionResults"]:
            found[f"{path}::{NOT_LOADED}"] = BROKEN
    return found


def _is_script_assertion(message: str) -> bool:
    return _SCRIPT_ASSERTS.match(message) is not None and _SCRIPT_BREAKS.search(message) is None


def _below(tree: Path, name: str) -> str:
    return Path(name).resolve().relative_to(tree.resolve()).as_posix()


def _json(report: Path, said: Said) -> Any:
    try:
        return json.loads(report.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        why = said.problem or said.text.strip()[-300:]
        raise CoreError("ERR_TESTS", f"the tests gave no report: {why}") from None


def _pytest(wall: Wall, tree: Path, files: list[str], limit_s: float) -> Results:
    report = _report(wall, "pytest.xml")
    words = [
        *(str(wall.tools.python), "-m", "pytest", "-q", "--tb=no"),
        "--continue-on-collection-errors",
        *(f"--junitxml={report}", "-o", "junit_family=xunit1"),
        *files,
    ]
    said = wall.run(words, tree, limit_s)
    try:
        cases = ElementTree.fromstring(report.read_text(encoding="utf-8")).iter("testcase")
    except (OSError, ElementTree.ParseError):
        why = said.problem or said.text.strip()[-300:]
        raise CoreError("ERR_TESTS", f"the tests gave no report: {why}") from None
    found: Results = {}
    for case in cases:
        inside = {child.tag: child.get("message", "") for child in case}
        name, path = case.get("name", ""), case.get("file", "")
        if not case.get("classname"):
            # A file that could not be loaded has only the name of its module.
            name = NOT_LOADED
        outcome = PASSED
        if "error" in inside:
            outcome = BROKEN
        elif "failure" in inside:
            outcome = SAYS_NO if _PYTHON_ASSERTS.match(inside["failure"]) else BROKEN
        elif "skipped" in inside:
            outcome = LEFT_OUT
        _worst(found, f"{path}::{name}", outcome)
    return found


def _cargo(wall: Wall, tree: Path, files: list[str], limit_s: float) -> Results:
    """Each file is a program of its own. One that does not build has said nothing."""
    found: Results = {}
    for path in files:
        named = FILES[RUST].fullmatch(path)
        assert named is not None
        words = [
            *("cargo", "test", "--offline", "--locked", "--package", named[1]),
            *(("--test", named[2]) if named[2] else ("--lib",)),
            *("--jobs", str(AT_ONCE)),
        ]
        said = wall.run(words, tree, limit_s)
        for name, state in _RUST_LINE.findall(said.text):
            outcome = {"ok": PASSED, "ignored": LEFT_OUT}.get(state, BROKEN)
            if outcome == BROKEN:
                told = re.search(_RUST_SAID.format(name=re.escape(name)), said.text, re.DOTALL)
                if told is not None and _RUST_ASSERTS.search(told[1]):
                    outcome = SAYS_NO
            _worst(found, f"{path}::{name}", outcome)
    return found
