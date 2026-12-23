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
from harness_eval.graders.integrity import check_installed, scorer_digest
from harness_eval.graders.machinery import machinery_check
from harness_eval.graders.model import ERROR, PASS, CheckResult, GradeResult, TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.receipt import verdict_of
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
# Python gives up on code that is nested too deeply with one of the last two.
EXPECTED_ERRORS = (OSError, ValueError, subprocess.SubprocessError, MemoryError, RecursionError)


def _guarded(name: str, check: Callable[[], CheckResult]) -> CheckResult:
    try:
        return check()
    except EXPECTED_ERRORS as error:
        return CheckResult(name, ERROR, f"could not run: {type(error).__name__}: {error}")


def _run_hidden(spec: TaskSpec, folder: Path, scorer: str) -> CheckResult:
    """The hidden tests, with the grader and the task compared before and after them."""
    try:
        check_installed()
        result = runners.run_hidden(spec, folder)
        check_installed()
    except RunnerError as error:
        return CheckResult("hidden-tests", ERROR, str(error))
    if scorer_digest(spec) != scorer:
        return CheckResult("hidden-tests", ERROR, "ERR_TASK_CHANGED: the task folder changed")
    return result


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
        scorer = scorer_digest(spec)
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
        checks.append(_guarded("hidden-tests", lambda: _run_hidden(spec, folder, scorer)))
    if spec.structure is not None:
        checks.append(_guarded("structure", lambda: structure_check(spec, folder)))
    if spec.facts is not None:
        checks.append(_guarded("answer-facts", lambda: answer_facts(spec, transcript)))
    ordered = tuple(checks)
    verdict = verdict_of([item.status for item in ordered])
    return GradeResult(task_id=spec.id, verdict=verdict, checks=ordered, scorer_sha256=scorer)
