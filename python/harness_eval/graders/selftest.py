"""The self-test judges every grader: the good answer must pass and each bad one must fail on the
check that its entry names. At least MIN_PROVING bad answers must be refused by nothing but the
checks of the task itself. The result of a task is a GraderSelfTest receipt (harness_protocol)."""

from __future__ import annotations

import tempfile
from collections import Counter
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from harness_protocol.eval_generated import GraderSelfTest

from harness_eval.graders import grading
from harness_eval.graders.imitations import imitations
from harness_eval.graders.integrity import scorer_digest
from harness_eval.graders.model import ERROR, FAIL, PASS, Answer, TaskSpec
from harness_eval.graders.workspace import apply_answer, copy_start

GOOD, BAD, IMITATION = "good", "bad", "imitation"
OWN_NAMES = ("hidden-tests", "structure", "answer-facts")
OWN_CHECKS = frozenset(OWN_NAMES)
MIN_PROVING = 6


@dataclass(frozen=True)
class Trial:
    """One answer and what became of it. `kind` is good, bad or imitation."""

    answer: str
    kind: str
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

    @property
    def passed(self) -> bool:
        return bool(self.record.passed)

    @property
    def refused_by(self) -> Counter[str]:
        """How many bad answers each check refuses."""
        return Counter(name for item in self.trials if item.kind == BAD for name in item.failing)

    @property
    def proving(self) -> int:
        """The bad answers that only the checks of this very task refuse. The others show that the
        common checks work, and they would do so for any task."""
        return sum(
            item.kind == BAD and item.ok and set(item.failing) <= OWN_CHECKS for item in self.trials
        )

    @property
    def could_not_run(self) -> tuple[str, ...]:
        """Why an answer got no verdict, for example a missing tool. Each reason once."""
        return tuple(dict.fromkeys(item.detail for item in self.trials if item.verdict == ERROR))


def materialize(task: TaskSpec, answer: Answer, work: Path) -> None:
    """Make the workspace `work` (not yet present) from the start state and the answer."""
    copy_start(task, work)
    if answer.base == "good":
        apply_answer(work, task.good)
    apply_answer(work, answer)


def _trial(task: TaskSpec, answer: Answer, kind: str) -> Trial:
    expect = "every check passes" if kind == GOOD else answer.expect
    try:
        with tempfile.TemporaryDirectory(prefix="selftest-") as tmp:
            work = Path(tmp) / "workspace"
            materialize(task, answer, work)
            result = grading.grade(task, work, answer.final_text)
    except (OSError, ValueError) as error:
        return Trial(answer.name, kind, expect, ERROR, (), f"could not apply: {error}", False)
    failing = tuple(item.name for item in result.checks if item.status == FAIL)
    if kind == GOOD:
        ok = result.verdict == PASS
    else:
        ok = result.verdict == FAIL and answer.expect in failing
    odd = [item for item in result.checks if item.status == result.verdict != PASS]
    detail = "; ".join(f"{item.name}: {item.detail}" for item in odd)
    return Trial(answer.name, kind, expect, result.verdict, failing, detail, ok)


def _task_trial(task: TaskSpec, trials: tuple[Trial, ...]) -> TaskTrial:
    accepted = sum(item.ok for item in trials if item.kind == GOOD)
    rejected = sum(item.ok for item in trials if item.kind != GOOD)
    record = GraderSelfTest(
        grader_id=task.id,
        scorer_sha256=scorer_digest(task),
        known_good_cases=1,
        known_bad_cases=len(trials) - 1,
        accepted_good=accepted,
        rejected_bad=rejected,
        passed=False,
    )
    found = TaskTrial(task.id, trials, record)
    passed = all(item.ok for item in trials) and accepted == 1 and found.proving >= MIN_PROVING
    return TaskTrial(task.id, trials, record.model_copy(update={"passed": passed}))


def self_test(tasks: Sequence[TaskSpec], workers: int = 8) -> list[TaskTrial]:
    """Run every answer of every task, in parallel, and group the trials by task."""
    jobs = []
    for task in tasks:
        jobs.append((task, task.good, GOOD))
        jobs += [(task, answer, BAD) for answer in task.bad]
        jobs += [(task, answer, IMITATION) for answer in imitations(task)]
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        results = list(pool.map(lambda job: _trial(*job), jobs))
    grouped = []
    for task in tasks:
        mine = [result for job, result in zip(jobs, results, strict=True) if job[0] is task]
        grouped.append(_task_trial(task, tuple(mine)))
    return grouped


def report(trial: TaskTrial) -> str:
    """One line for a task, and under a failed one a line for each reason."""
    good = trial.trials[0].verdict
    refused = ", ".join(f"{name} {count}" for name, count in trial.refused_by.most_common())
    lines = [
        f"{'passed' if trial.passed else 'FAILED':<8}{trial.task_id:<28} good {good:<6}"
        f"refused {trial.record.rejected_bad}/{trial.record.known_bad_cases}, "
        f"{trial.proving} of them only by the task itself ({refused})"
    ]
    if trial.passed:
        return lines[0]
    for item in trial.trials:
        if not item.ok:
            failing = ", ".join(item.failing) or "nothing"
            lines.append(
                f"        {item.answer}: {item.verdict}, wanted {item.expect}, refused by "
                f"{failing}. {item.detail[:300]}"
            )
    if trial.proving < MIN_PROVING:
        lines.append(
            f"        {trial.proving} bad answers are refused only by {', '.join(OWN_NAMES)}; "
            f"at least {MIN_PROVING} are needed, or the task proves little"
        )
    return "\n".join(lines)
