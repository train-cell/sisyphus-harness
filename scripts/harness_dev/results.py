"""Collect the name and outcome of every single test, so that the plan trace can check them."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

PASSED, FAILED, SKIPPED = "passed", "failed", "skipped"
# The report of the last complete run. The trace, the gates and the records read only this file.
RESULT_FILE = ".cache/check/last-full.json"
# The tests behind the wall of `scripts/no-network.sh`. Only the gates read it.
NO_NETWORK = "no-network"
# The step of such a run that looks for the wall itself.
NETWORK_CLOSED = "network-closed"
# The name of a file that failed before any of its tests.
NOT_LOADED = "::(file could not be loaded)"
# The name of a file that failed although each of its tests is good: a hook of it failed.
OUTSIDE = "::(something outside of its tests failed)"
NO_NETWORK_FILE = f".cache/check/last-{NO_NETWORK}.json"
RUST_LINE = re.compile(
    r"^test (?P<name>\S.*?)(?: - should panic)? \.\.\. (?P<result>ok|FAILED|ignored)"
)


RUST_SUMMARY = re.compile(r"(?m)^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored")


def keep_worst(found: dict[str, str], name: str, outcome: str) -> None:
    """Two tests may share a name. Then a pass of one does not hide what happened to the other."""
    order = (FAILED, SKIPPED, PASSED)
    found[name] = min(found.get(name, PASSED), outcome, key=order.index)


def is_complete_rust_output(output: str, found: dict[str, str]) -> bool:
    """True when the program's own count agrees with the tests that were read from its output."""
    summary = RUST_SUMMARY.search(output)
    states = list(found.values())
    read = [states.count(state) for state in (PASSED, FAILED, SKIPPED)]
    return summary is not None and [int(number) for number in summary.groups()] == read


def rust_results(source: str, output: str) -> dict[str, str]:
    """Outcomes from one Rust test program. `source` is the path of its main source file."""
    outcome = {"ok": PASSED, "FAILED": FAILED, "ignored": SKIPPED}
    return {
        f"{source}::{match.group('name')}": outcome[match.group("result")]
        for match in map(RUST_LINE.match, output.splitlines())
        if match
    }


def vitest_results(root: Path, report: Path) -> dict[str, str]:
    data = json.loads(report.read_text(encoding="utf-8"))
    found: dict[str, str] = {}
    for file in data["testResults"]:
        path = Path(file["name"]).resolve().relative_to(root).as_posix()
        for case in file["assertionResults"]:
            title = " > ".join([*case["ancestorTitles"], case["title"]])
            outcome = {"passed": PASSED, "failed": FAILED}.get(case["status"], SKIPPED)
            keep_worst(found, f"{path}::{title}", outcome)
        states = {case["status"] for case in file["assertionResults"]}
        # `message` is what went wrong outside of the tests, also when a test failed too.
        if file["status"] == "failed" and ("failed" not in states or file["message"]):
            found[f"{path}{OUTSIDE if states else NOT_LOADED}"] = FAILED
    return found


def pytest_results(report: Path, name: str) -> dict[str, str]:
    """The results of one test file. There are none when its program ended early, or when they speak
    about another file too. A file without results counts as one that did not run."""
    try:
        data = json.loads(report.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    is_right = isinstance(data, dict) and all(
        key.startswith(f"{name}::") and isinstance(value, str) for key, value in data.items()
    )
    return data if is_right else {}


def playwright_results(report: Path, test_dir: str) -> dict[str, str]:
    """A test that a helper has written belongs to the file that calls it, which alone can run."""
    data = json.loads(report.read_text(encoding="utf-8"))
    found: dict[str, str] = {}

    def visit(file: str, suite: dict[str, Any], titles: list[str]) -> None:
        for spec in suite.get("specs", []):
            name = " > ".join([*titles, spec["title"]])
            states = {playwright_outcome(test) for test in spec["tests"]}
            # In one of several browsers a test may say that it is not for this one.
            outcome = FAILED if FAILED in states else PASSED if PASSED in states else SKIPPED
            keep_worst(found, f"{test_dir}/{file}::{name}", outcome)
        for child in suite.get("suites", []):
            visit(file, child, [*titles, child["title"]])

    for suite in data.get("suites", []):
        visit(suite["file"], suite, [])
    return found


def playwright_outcome(test: dict[str, Any]) -> str:
    """Playwright also calls a test skipped that never began, because something before it failed.
    Only one that says itself that it is not to run here expects that."""
    if test["status"] == "skipped":
        return SKIPPED if test["expectedStatus"] == "skipped" else FAILED
    return PASSED if test["status"] == "expected" else FAILED


# The words of Playwright on the test that ran when a program of the tests ended.
DIED = "worker process exited unexpectedly"


def only_tests_failed(report: Path) -> bool:
    """Playwright lays all that went wrong to tests: it has no error beside them, and none of its
    programs died."""
    data = json.loads(report.read_text(encoding="utf-8"))

    def runs(suite: dict[str, Any]) -> Iterator[dict[str, Any]]:
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                yield from test["results"]
        for child in suite.get("suites", []):
            yield from runs(child)

    return not data["errors"] and not any(
        DIED in error.get("message", "")
        for suite in data["suites"]
        for run in runs(suite)
        for error in run["errors"]
    )
