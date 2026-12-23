"""Grades one workspace against one task. Contract checks run first, in a fixed order.

The grader never runs anything in the workspace itself: tests run on a copy. A check that cannot
run says error, and an error is never a pass.
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from pathlib import Path

from harness_eval.graders import runners
from harness_eval.graders.checks import (
    allowed_writes,
    answer_facts,
    no_stub,
    visible_tests_intact,
)
from harness_eval.graders.machinery import machinery_check
from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, GradeResult, TaskSpec
from harness_eval.graders.spec import TaskSpecError, load_task
from harness_eval.graders.structure import structure_check
from harness_eval.graders.workspace import changes_between, is_new_test, tree_entries

CHECK_ORDER = (
    "allowed-writes",
    "tests-intact",
    "no-stub",
    "test-machinery",
    "hidden-tests",
    "structure",
    "answer-facts",
)
EXPECTED_ERRORS = (OSError, ValueError, subprocess.SubprocessError, UnicodeError)


def _guarded(name: str, check: Callable[[], CheckResult]) -> CheckResult:
    try:
        return check()
    except EXPECTED_ERRORS as error:
        return CheckResult(name, ERROR, f"could not run: {type(error).__name__}: {error}")


def _verdict(checks: tuple[CheckResult, ...]) -> str:
    if any(item.status == ERROR for item in checks):
        return ERROR
    if any(item.status == FAIL for item in checks):
        return FAIL
    return PASS


def grade(task: TaskSpec | Path, folder: Path, transcript: str | None = None) -> GradeResult:
    """Grade the workspace `folder` for the task. `transcript` is the arm's final answer text."""
    try:
        spec = task if isinstance(task, TaskSpec) else load_task(task)
    except TaskSpecError as error:
        name = task.name if isinstance(task, Path) else task.id
        failed = CheckResult("task-spec", ERROR, str(error))
        return GradeResult(task_id=name, verdict=ERROR, checks=(failed,))
    if not folder.is_dir():
        missing = CheckResult("workspace", ERROR, f"no workspace folder at {folder}")
        return GradeResult(task_id=spec.id, verdict=ERROR, checks=(missing,))
    if (folder / ".git").exists():
        refused = CheckResult(
            "workspace",
            ERROR,
            "ERR_WORKSPACE_GIT: the workspace has a .git folder; copy the work without it",
        )
        return GradeResult(task_id=spec.id, verdict=ERROR, checks=(refused,))
    try:
        start = tree_entries(spec.root / "repo")
        end = tree_entries(folder)
    except OSError as error:
        unreadable = CheckResult("workspace", ERROR, f"cannot read the workspace: {error}")
        return GradeResult(task_id=spec.id, verdict=ERROR, checks=(unreadable,))
    changes = changes_between(start, end)
    judged = tuple(item for item in changes if not is_new_test(spec, item))
    contract: list[CheckResult] = [
        _guarded("allowed-writes", lambda: allowed_writes(spec, changes)),
        _guarded("tests-intact", lambda: visible_tests_intact(spec, start, end)),
        _guarded("no-stub", lambda: no_stub(spec, folder, judged)),
        _guarded(
            "test-machinery",
            lambda: machinery_check(spec.root / "repo", spec.code_language, folder, judged),
        ),
    ]
    checks = list(contract)
    # The hidden tests judge nothing when the arm wrote outside its files, changed the visible
    # tests or added test machinery, so they do not run then (§11.3: cheap checks first).
    judge_intact = [item for item in contract if item.name != "no-stub"]
    if spec.tests_expected and all(item.status == PASS for item in judge_intact):
        checks.append(_guarded("hidden-tests", lambda: runners.run_hidden(spec, folder)))
    if spec.structure is not None:
        checks.append(_guarded("structure", lambda: structure_check(spec, folder)))
    if spec.facts is not None:
        checks.append(_guarded("answer-facts", lambda: answer_facts(spec, transcript)))
    ordered = tuple(checks)
    return GradeResult(task_id=spec.id, verdict=_verdict(ordered), checks=ordered)
