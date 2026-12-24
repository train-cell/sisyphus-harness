"""Gives exercises and judges what came back, in a process of its own (plan Appendix J2, D15).

Whoever runs the model gets the prompt and the start files, and nothing else. The right values are
made again from the seed when an answer is judged. While the model works they are neither on the
disk nor among the arguments of a process, so a model that looks around finds nothing.
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any, NamedTuple

from harness_eval.ability.families import FAMILIES, exercise
from harness_eval.ability.suite import VERSION, suite_digest
from harness_eval.arena.workspace import keep_work
from harness_eval.graders.authoring import write_task
from harness_eval.graders.grading import grade
from harness_eval.graders.model import ERROR, PASS, GradeResult
from harness_eval.graders.spec import load_task

MAX_INDEX = 1_000
MIN_SEED_BYTES = 16
# No family has more kinds of exercises than this, counted once for each language.
KINDS = 8
COMPLETED = "completed"
# The model is told to read two files with one answer. One after the other is another ability.
CALLS_TOGETHER = {"parallel_tools": 2}
CAPS = ("time_limit_s", "token_limit")


class ExamError(ValueError):
    """A request that makes no sense, or a judge that could not judge. Neither is a result."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail


class Attempt(NamedTuple):
    """What the runner saw. How it ended and how it called comes from the record of the run."""

    work: Path
    final_text: str
    ended: str
    calls_together: int


class Examiner:
    def __init__(self, seed: bytes) -> None:
        if len(seed) < MIN_SEED_BYTES:
            raise ExamError("ERR_EXAM_SEED", f"a seed has at least {MIN_SEED_BYTES} bytes")
        self._seed = seed

    def suite(self) -> dict[str, Any]:
        """The families in their order, each with what one attempt may use."""
        families = []
        for name in FAMILIES:
            # Every exercise of a family has the same limits.
            first = exercise(self._seed, name, 0)
            families.append({"name": name, **{cap: first[cap] for cap in CAPS}})
        return {"version": VERSION, "sha256": suite_digest(), "families": families}

    def check(self) -> None:
        """Whether work can be judged here at all. Asked before the first question to a model, which
        somebody may have to pay: the judges need their programs, and a wall around strange code."""
        languages: dict[str, dict[str, Any]] = {}
        for name in FAMILIES:
            for index in range(KINDS):
                draft = exercise(self._seed, name, index)
                languages.setdefault(draft["code_language"], draft)
        languages.pop("none", None)
        for draft in languages.values():
            with tempfile.TemporaryDirectory(prefix="exam-") as made:
                task = Path(made) / draft["id"]
                write_task(task, draft)
                # Nothing was done yet, so this does not pass. It only has to be judged.
                _judged(grade(load_task(task), task / "repo", "", needs_wall=True))

    def exercise(self, family: str, index: int) -> dict[str, Any]:
        draft = self._draft(family, index)
        return {
            "prompt": draft["prompt"],
            "files": draft["repo"],
            "language": draft["request_language"],
            **{cap: draft[cap] for cap in CAPS},
        }

    def grade(self, family: str, index: int, attempt: Attempt) -> dict[str, Any]:
        draft = self._draft(family, index)
        if attempt.ended != COMPLETED:
            return _said(False, f"the run ended with {attempt.ended}")
        together = CALLS_TOGETHER.get(family, 0)
        if attempt.calls_together < together:
            found = attempt.calls_together
            return _said(False, f"at most {found} call(s) in one answer, and {together} were asked")
        with tempfile.TemporaryDirectory(prefix="exam-") as made:
            folder = Path(made)
            write_task(folder / draft["id"], draft)
            kept = folder / "work"
            if problems := keep_work(attempt.work, kept):
                return _said(False, "; ".join(problems))
            task = load_task(folder / draft["id"])
            return _judged(grade(task, kept, attempt.final_text, needs_wall=True))

    def _draft(self, family: str, index: int) -> dict[str, Any]:
        if family not in FAMILIES:
            raise ExamError("ERR_EXAM_FAMILY", f"there is no family {family}")
        if not 0 <= index < MAX_INDEX:
            raise ExamError("ERR_EXAM_INDEX", f"an exercise has a number from 0 to {MAX_INDEX - 1}")
        return exercise(self._seed, family, index)


def _judged(result: GradeResult) -> dict[str, Any]:
    why = "; ".join(f"{one.name}: {one.detail}" for one in result.checks if one.status != PASS)
    if result.verdict == ERROR:
        raise ExamError("ERR_EXAM_JUDGE", why)
    return _said(result.verdict == PASS, why)


def _said(is_passed: bool, why: str) -> dict[str, Any]:
    return {"passed": is_passed, "why": why}
