"""Right answers of the arena tasks: each stored right answer must pass its task's grader.

A right answer that the grader refuses is a fault of the task (the hidden test asks for more than
the prompt says) or of the grader. An entry with known_limit names the check that refuses it for
a known reason. The test then insists on that refusal, so a fixed grader makes this test fail and
the entry loses its known_limit.
"""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders import grading
from harness_eval.graders.model import (
    PASS,
    TEXT_KINDS,
    Answer,
    Creation,
    Edit,
    GradeResult,
    TaskSpec,
)
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import apply_answer, copy_start

ROOT = Path(__file__).resolve().parents[4]
EVALS = ROOT / "evals"
MINIMUM_RIGHT = {"text": 5, "code": 2}


def _task_folders() -> list[Path]:
    return sorted(path.parent for path in EVALS.glob("*/tasks/*/right-answers.toml"))


def _answer(entry: dict[str, Any]) -> tuple[Answer, str | None]:
    edits = tuple(
        Edit(item["path"], item["find"], item["replace"]) for item in entry.get("edit", [])
    )
    creates = tuple(Creation(item["path"], item["text"]) for item in entry.get("create", []))
    answer = Answer(
        entry["name"],
        entry["reason"],
        "",
        "start",
        edits,
        creates,
        tuple(entry.get("delete", [])),
        entry.get("final_text"),
    )
    return answer, entry.get("known_limit")


def _grade(task: TaskSpec, answer: Answer, work: Path) -> GradeResult:
    copy_start(task, work)
    apply_answer(work, answer)
    return grading.grade(task, work, answer.final_text)


def _failing(result: GradeResult) -> dict[str, str]:
    return {item.name: item.detail for item in result.checks if item.status != PASS}


@pytest.mark.parametrize("folder", _task_folders(), ids=lambda path: path.parent.name)
def test_every_right_answer_passes_its_grader(folder: Path, tmp_path: Path) -> None:
    task = load_task(folder)
    raw = tomllib.loads((folder / "right-answers.toml").read_text(encoding="utf-8"))
    entries = raw["right"]
    minimum = MINIMUM_RIGHT["text"] if task.kind in TEXT_KINDS else MINIMUM_RIGHT["code"]
    assert len(entries) >= minimum, f"{task.id} needs at least {minimum} right answers"
    for index, entry in enumerate(entries):
        answer, known = _answer(entry)
        result = _grade(task, answer, tmp_path / f"run-{index}")
        if known is None:
            assert result.verdict == PASS, f"{task.id} / {answer.name}: {_failing(result)}"
        else:
            check = known.split(":", 1)[0]
            assert check in _failing(result), (
                f"{task.id} / {answer.name} is no longer refused by {check}: remove known_limit"
            )
