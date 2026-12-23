"""The self-test judges every grader: the good answer must pass and each bad one must fail on the
check that its entry names. The result of a task is a GraderSelfTest receipt (harness_protocol)."""

from __future__ import annotations

import hashlib
import tempfile
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from harness_protocol.eval_generated import GraderSelfTest

from harness_eval.graders import grading
from harness_eval.graders.imitations import imitations
from harness_eval.graders.model import ERROR, FAIL, PASS, Answer, TaskSpec
from harness_eval.graders.workspace import apply_answer, copy_start

PACKAGE = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Trial:
    answer: str
    expect: str
    verdict: str
    failing: tuple[str, ...]
    detail: str
    ok: bool


@dataclass(frozen=True)
class TaskTrial:
    task_id: str
    trials: tuple[Trial, ...]
    record: GraderSelfTest
    passed: bool


def materialize(task: TaskSpec, answer: Answer, work: Path) -> None:
    """Make the workspace `work` (not yet present) from the start state and the answer."""
    copy_start(task, work)
    if answer.base == "good":
        apply_answer(work, task.good)
    apply_answer(work, answer)


def scorer_digest(task: TaskSpec) -> str:
    """Digest of the grader: its own source and the hidden files of this task."""
    digest = hashlib.sha256()
    for source in sorted(PACKAGE.glob("*.py")):
        digest.update(source.name.encode("utf-8") + b"\0" + source.read_bytes())
    for source in sorted((task.root / "grader").rglob("*")):
        if source.is_file():
            rel = source.relative_to(task.root / "grader").as_posix()
            digest.update(rel.encode("utf-8") + b"\0" + source.read_bytes())
    return digest.hexdigest()


def _trial(task: TaskSpec, answer: Answer, is_good: bool) -> Trial:
    expect = "accept" if is_good else "reject"
    try:
        with tempfile.TemporaryDirectory(prefix="selftest-") as tmp:
            work = Path(tmp) / "workspace"
            materialize(task, answer, work)
            result = grading.grade(task, work, answer.final_text)
    except (OSError, ValueError) as error:
        return Trial(answer.name, expect, ERROR, (), f"could not apply: {error}", False)
    failing = tuple(item.name for item in result.checks if item.status == FAIL)
    if is_good:
        ok = result.verdict == PASS
    else:
        ok = result.verdict == FAIL and answer.expect in failing
    detail = "; ".join(f"{item.name}: {item.status} {item.detail}" for item in result.checks)
    return Trial(answer.name, expect, result.verdict, failing, detail, ok)


def _record(task: TaskSpec, trials: tuple[Trial, ...], digest: str) -> GraderSelfTest:
    good_ok = trials[0].ok
    rejected = sum(1 for item in trials[1:] if item.ok)
    passed = good_ok and rejected == len(task.bad) + len(imitations(task)) and len(task.bad) >= 10
    return GraderSelfTest(
        grader_id=task.id,
        scorer_sha256=digest,
        known_good_cases=1,
        known_bad_cases=len(task.bad) + len(imitations(task)),
        accepted_good=1 if good_ok else 0,
        rejected_bad=rejected,
        passed=passed,
    )


def self_test(tasks: Sequence[TaskSpec], workers: int = 8) -> list[TaskTrial]:
    """Run every answer of every task, in parallel, and group the trials by task."""
    jobs = [(task, task.good, True) for task in tasks]
    jobs += [(task, answer, False) for task in tasks for answer in (*task.bad, *imitations(task))]
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        results = list(pool.map(lambda job: _trial(*job), jobs))
    grouped: list[TaskTrial] = []
    for task in tasks:
        mine = tuple(
            result
            for (owner, _answer, _good), result in zip(jobs, results, strict=True)
            if owner is task
        )
        digest = scorer_digest(task)
        record = _record(task, mine, digest)
        grouped.append(TaskTrial(task.id, mine, record, record.passed))
    return grouped
