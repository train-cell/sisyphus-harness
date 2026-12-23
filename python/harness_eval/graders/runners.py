"""Runs the hidden tests of a task on a copy of the answer, and judges what the run really did.

A pass needs all of these. Every canary, a test that must fail with the word of this run, failed
with it: one canary for each assertion that the tests use. Every test of the task, visible and
hidden, was reported exactly once, by name, and passed. The run ended as a complete run ends.
Nothing that the answer prints is evidence. The judged code still runs next to the tests, so
`machinery.py` refuses code that could reach them, and each runner takes away what such code would
need. A real wall between them comes with the sandbox of M1.7.
"""

from __future__ import annotations

import shutil
import tempfile
from collections.abc import Callable, Mapping
from pathlib import Path

from harness_eval.graders import run_python, run_rust, run_typescript
from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.run_model import NOT_TRUSTED, Order, Outcome, Report, test_files
from harness_eval.graders.workspace import BUILD_PRODUCTS, restore_test_folders

NAME = "hidden-tests"
TAIL = 1200
LIMIT_S = 60.0
RUNNERS: dict[str, Callable[[TaskSpec, Order], Report]] = {
    "python": run_python.run_tests,
    "typescript": run_typescript.run_tests,
    "rust": run_rust.run_tests,
}


def expected_names(task: TaskSpec) -> frozenset[str]:
    """Every test of the task by name: the visible tests the arm sees and the hidden ones.

    Python names are Class.method; TypeScript names are the titles; Rust names are file::function.
    """
    names: set[str] = set()
    for rel, path in test_files(task).items():
        text = path.read_text(encoding="utf-8")
        if task.code_language == "python" and rel.endswith(".py"):
            names |= run_python.names(text)
        elif task.code_language == "typescript" and rel.endswith(".test.ts"):
            names |= run_typescript.names(text)
        elif task.code_language == "rust" and rel.endswith(".rs"):
            names |= run_rust.names(rel, text)
    return frozenset(names)


def judge_canaries(report: Report, word: str) -> str | None:
    """None when each canary failed once, with the word of this run."""
    for name in sorted(report.canaries):
        seen = report.outcomes.get(name, [])
        if len(seen) != 1 or seen[0].status != "fail" or word not in seen[0].message:
            return (
                f"{NOT_TRUSTED}: a test that must fail did not fail; "
                "the assertions or the report cannot be believed"
            )
    return None if report.canaries else f"{NOT_TRUSTED}: the run had no canary"


def judge_names(expected: frozenset[str], outcomes: Mapping[str, list[Outcome]]) -> str | None:
    """None when every expected test is reported exactly once, by name, and passed."""
    missing = sorted(expected - set(outcomes))
    extra = sorted(set(outcomes) - expected)
    if missing:
        said = next((outcomes[name][0].message for name in extra if outcomes[name][0].message), "")
        reason = f" ({said[-600:]})" if said else ""
        return f"{NOT_TRUSTED}: not reported: " + ", ".join(missing[:5]) + reason
    if extra:
        return "reported but not in the task: " + ", ".join(extra[:5])
    for name in sorted(expected):
        seen = outcomes[name]
        if len(seen) != 1:
            return f"{name} reported {len(seen)} times"
        if seen[0].status != "pass":
            return f"{name} {seen[0].status}: {seen[0].message[-600:]}"
    return None


def run_hidden(task: TaskSpec, folder: Path, timeout_s: float = LIMIT_S) -> CheckResult:
    """Copy the answer, add the hidden tests and the canaries, run them, and judge the report."""
    if task.code_language not in RUNNERS:
        return CheckResult(NAME, PASS, "no code, so no tests")
    try:
        with tempfile.TemporaryDirectory(prefix="grade-") as tmp:
            workdir = Path(tmp)
            order = Order(workdir / "work", workdir, timeout_s)
            shutil.copytree(
                folder,
                order.work,
                symlinks=True,
                ignore=shutil.ignore_patterns(*BUILD_PRODUCTS, "*.pyc"),
            )
            restore_test_folders(task, order.work)
            report = RUNNERS[task.code_language](task, order)
    except RunnerError as error:
        return CheckResult(NAME, ERROR, f"cannot run: {error}")
    if report.problem:
        return CheckResult(NAME, FAIL, report.problem[-TAIL:])
    reported = {name: seen for name, seen in report.outcomes.items() if name not in report.canaries}
    expected = expected_names(task)
    problem = judge_canaries(report, order.word) or judge_names(expected, reported)
    if problem:
        return CheckResult(NAME, FAIL, problem[:TAIL])
    if len(expected) != task.tests_expected:
        return CheckResult(
            NAME, ERROR, f"{len(expected)} tests named, {task.tests_expected} expected"
        )
    return CheckResult(
        NAME,
        PASS,
        f"{len(expected)} test(s) passed, each reported once by name, "
        f"and {len(report.canaries)} canaries failed",
    )
