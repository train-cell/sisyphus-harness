"""Grades one workspace against one task. Contract checks run first, in a fixed order.

The grader never runs anything in the workspace itself: the cases run on a copy. One rule decides
between the two verdicts that are no pass (D16). `fail`: the cause lies in the work, because a check
failed or because the work cannot be read, copied, parsed or run as it was left. `error`: the cause
lies with us, so there is no result. A failed check wins over one that could not run. Only a grader
or a task that changed beats everything, because then no verdict counts.

A grader that never ends gives no receipt. So that its caller can tell the two apart then too, it
says when it has read everything of ours and begins with the work.
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from pathlib import Path

from harness_eval.graders import cases, last_line, runners
from harness_eval.graders.checks import allowed_writes, no_stub, visible_tests_intact
from harness_eval.graders.integrity import check_installed, scorer_digest
from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, GradeResult, TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.receipt import verdict_of
from harness_eval.graders.spec import TaskSpecError, load_task
from harness_eval.graders.structure import structure_check
from harness_eval.graders.workspace import (
    WorkError,
    changes_between,
    is_new_test,
    reading_the_work,
    tree_entries,
)

# Printed on stderr. No code of the work has run before it, so nobody else can have said it.
WORK_BEGINS = "graders: the grader and the task are sound; from here on the work is judged"
INTEGRITY = "integrity"
WORKSPACE = "workspace"
HAS_GIT = (
    "ERR_WORKSPACE_GIT: the workspace has a .git, which the caller removes before it grades "
    "(the arena runner does); grade a copy of the work without it"
)


def _only(task_id: str, name: str, status: str, detail: str, scorer: str = "") -> GradeResult:
    """A grade that ended at its first step."""
    return GradeResult(task_id, status, (CheckResult(name, status, detail),), scorer)


def _reads(name: str, check: Callable[[], CheckResult]) -> CheckResult:
    """A check that reads the work."""
    try:
        with reading_the_work():
            return check()
    except WorkError as error:
        return CheckResult(name, FAIL, str(error))
    except OSError as error:
        return CheckResult(name, ERROR, f"could not run: {type(error).__name__}: {error}")


def _run_cases(spec: TaskSpec, folder: Path, needs_wall: bool) -> tuple[CheckResult, str | None]:
    """The cases, and the wall around the judged code when it ran."""
    run = runners.run_cases_behind_a_wall if needs_wall else runners.run_cases
    try:
        ran = run(spec, folder)
    except WorkError as error:
        return CheckResult(cases.NAME, FAIL, str(error)), None
    except RunnerError as error:
        return CheckResult(cases.NAME, ERROR, str(error)), None
    except (OSError, ValueError, subprocess.SubprocessError, MemoryError, RecursionError) as error:
        reason = f"could not run: {type(error).__name__}: {error}"
        return CheckResult(cases.NAME, ERROR, reason), None
    return ran.result, ran.isolation


def _changed(spec: TaskSpec, scorer: str) -> str:
    """Why no verdict counts, or an empty text. Without a wall (`none`) the judged code could have
    written to the grader or to the task."""
    try:
        check_installed()
        same = scorer_digest(spec) == scorer
    except RunnerError as error:
        return str(error)
    except OSError as error:
        return f"ERR_TASK_CHANGED: the task folder cannot be read again: {error}"
    return "" if same else "ERR_TASK_CHANGED: the task folder changed"


def _entries(folder: Path) -> dict[str, str]:
    """The files of the workspace. Raises an OSError when there is none to grade."""
    if not folder.is_dir():
        raise FileNotFoundError(f"no workspace folder at {folder}")
    with reading_the_work():
        # Listed and not asked for: where names have no case, `.GIT` would answer to `.git` too.
        if any(path.name == ".git" for path in folder.iterdir()):
            raise RunnerError(HAS_GIT)
        return tree_entries(folder)


def grade(
    task: TaskSpec | Path,
    folder: Path,
    transcript: str | None = None,
    on_work: Callable[[], None] | None = None,
    *,
    needs_wall: bool = False,
) -> GradeResult:
    """Grade the workspace `folder` for the task. `transcript` is the arm's final answer text.
    `on_work` is called once, right before the first look at the work. With `needs_wall` it is an
    error when there is no wall around the judged code, and the code does not run."""
    try:
        spec = task if isinstance(task, TaskSpec) else load_task(task)
        scorer = scorer_digest(spec)
        start = tree_entries(spec.root / "repo")
    except (TaskSpecError, OSError) as error:
        name = task.name if isinstance(task, Path) else task.id
        return _only(name, "task-spec", ERROR, str(error))
    try:
        check_installed()
    except RunnerError as error:
        return _only(spec.id, INTEGRITY, ERROR, str(error), scorer)
    if on_work is not None:
        on_work()
    try:
        end = _entries(folder)
    except WorkError as error:
        return _only(spec.id, WORKSPACE, FAIL, str(error), scorer)
    except (RunnerError, OSError) as error:
        return _only(spec.id, WORKSPACE, ERROR, str(error), scorer)
    changes = changes_between(start, end)
    judged = tuple(item for item in changes if not is_new_test(spec, item))
    contract = [allowed_writes(spec, changes), visible_tests_intact(spec, start, end)]
    checks = [*contract, _reads("no-stub", lambda: no_stub(spec, folder, judged))]
    isolation = None
    # Work that broke the contract is not run: a link could lead anywhere (§11.3: cheap first).
    if spec.cases and all(item.status == PASS for item in contract):
        result, isolation = _run_cases(spec, folder, needs_wall)
        checks.append(result)
    if spec.structure is not None:
        checks.append(_reads("structure", lambda: structure_check(spec, folder)))
    if spec.answer is not None:
        checks.append(last_line.judge(spec.answer, transcript))
    if reason := _changed(spec, scorer):
        checks = [CheckResult(INTEGRITY, ERROR, reason)]
    ordered = tuple(checks)
    verdict = verdict_of([item.status for item in ordered])
    return GradeResult(spec.id, verdict, ordered, scorer, isolation)
