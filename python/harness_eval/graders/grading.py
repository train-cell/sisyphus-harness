"""Grades one workspace against one task. Contract checks run first, in a fixed order.

The grader never runs anything in the workspace itself: the cases run on a copy. A check that cannot
run says error, and an error is never a pass.
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from pathlib import Path

from harness_eval.graders import cases, last_line, runners
from harness_eval.graders.checks import allowed_writes, no_stub, visible_tests_intact
from harness_eval.graders.integrity import check_installed, scorer_digest
from harness_eval.graders.model import ERROR, PASS, CheckResult, GradeResult, TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.receipt import verdict_of
from harness_eval.graders.spec import TaskSpecError, load_task
from harness_eval.graders.structure import structure_check
from harness_eval.graders.workspace import changes_between, is_new_test, tree_entries

# Python gives up on code that is nested too deeply with one of the last two.
EXPECTED_ERRORS = (OSError, ValueError, subprocess.SubprocessError, MemoryError, RecursionError)


def _guarded(name: str, check: Callable[[], CheckResult]) -> CheckResult:
    try:
        return check()
    except EXPECTED_ERRORS as error:
        return CheckResult(name, ERROR, f"could not run: {type(error).__name__}: {error}")


def _run_cases(spec: TaskSpec, folder: Path, scorer: str) -> tuple[CheckResult, str | None]:
    """The cases and the wall around them. The grader and the task are compared before and after:
    without a wall (`none`) the judged code could have written there."""
    try:
        check_installed()
        ran = runners.run_cases(spec, folder)
        check_installed()
        if scorer_digest(spec) != scorer:
            raise RunnerError("ERR_TASK_CHANGED: the task folder changed")
    except RunnerError as error:
        return CheckResult(cases.NAME, ERROR, str(error)), None
    except EXPECTED_ERRORS as error:
        return CheckResult(
            cases.NAME, ERROR, f"could not run: {type(error).__name__}: {error}"
        ), None
    return ran.result, ran.isolation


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
    ]
    checks = [*contract, _guarded("no-stub", lambda: no_stub(spec, folder, judged))]
    isolation = None
    # Work that broke the contract is not run: a link could lead anywhere (§11.3: cheap first).
    if spec.cases and all(item.status == PASS for item in contract):
        result, isolation = _run_cases(spec, folder, scorer)
        checks.append(result)
    if spec.structure is not None:
        checks.append(_guarded("structure", lambda: structure_check(spec, folder)))
    if spec.answer is not None:
        checks.append(last_line.judge(spec.answer, transcript))
    ordered = tuple(checks)
    verdict = verdict_of([item.status for item in ordered])
    return GradeResult(spec.id, verdict, ordered, scorer, isolation)
