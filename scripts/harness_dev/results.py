"""Collect the name and outcome of every single test, so that the plan trace can check them."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

PASSED, FAILED, SKIPPED = "passed", "failed", "skipped"
# The report of the last complete run. The trace, the gates and the records read only this file.
RESULT_FILE = ".cache/check/last-full.json"
RUST_LINE = re.compile(
    r"^test (?P<name>\S.*?)(?: - should panic)? \.\.\. (?P<result>ok|FAILED|ignored)"
)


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
            found[f"{path}::{title}"] = {"passed": PASSED, "failed": FAILED}.get(
                case["status"], SKIPPED
            )
        if file["status"] == "failed" and not file["assertionResults"]:
            found[f"{path}::(file could not be loaded)"] = FAILED
    return found


def pytest_results(report: Path) -> dict[str, str]:
    data: dict[str, str] = json.loads(report.read_text(encoding="utf-8"))
    return data


def playwright_results(root: Path, report: Path, test_dir: str) -> dict[str, str]:
    data = json.loads(report.read_text(encoding="utf-8"))
    found: dict[str, str] = {}

    def visit(suite: dict[str, Any], titles: list[str]) -> None:
        for spec in suite.get("specs", []):
            path = f"{test_dir}/{spec['file']}"
            name = " > ".join([*titles, spec["title"]])
            results = [test["status"] for test in spec["tests"]]
            if all(status == "skipped" for status in results):
                outcome = SKIPPED
            else:
                outcome = PASSED if all(s in {"expected", "skipped"} for s in results) else FAILED
            found[f"{path}::{name}"] = outcome
        for child in suite.get("suites", []):
            title = child["title"]
            is_file = title == child.get("file")
            visit(child, titles if is_file else [*titles, title])

    for suite in data.get("suites", []):
        visit(suite, [])
    return found
