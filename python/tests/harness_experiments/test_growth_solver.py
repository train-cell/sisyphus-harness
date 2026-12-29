"""The model that solves the tasks of the trials of G1 (`evals/experiments/g1/solver.py`), as the
Arena starts it. What it can do with a pack comes from the program of the pack.

stands in: a model with its harness, which is outside of us. The tasks, the program of the pack and
the grader that judges the answers are the real ones.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.arena.task import load_suite
from harness_eval.gate.tasks import OPEN_SUITES
from harness_eval.graders.authoring import write_task
from harness_evolve.grow.plugin import CASES, ENTRY, TOOLS
from harness_evolve.prove.ability import drafts_of
from harness_experiments.pilot.gaps import FOLDER, load_gaps

SOLVER = FOLDER / "solver.py"
HARMED = load_gaps().all[3].harms[0]


class Place:
    def __init__(self, folder: Path) -> None:
        self._folder = folder
        wish = json.dumps({"capability": "count_lines"})
        done = subprocess.run(
            [sys.executable, "-I", str(FOLDER / "writer.py")],
            input=wish, capture_output=True, text=True, check=True,
        )  # fmt: skip
        self.files: dict[str, str] = json.loads(json.loads(done.stdout)["text"])
        self.examples = folder / "examples"
        drafts = drafts_of("wish-1", {name: text.encode() for name, text in self.files.items()})
        for draft in drafts[:2]:
            write_task(self.examples / draft["id"], draft)
        self.lay("new", self.files)
        self.lay("old", {})

    def lay(self, name: str, files: dict[str, str]) -> None:
        pack = self._folder / name / "toolpack-grow-1"
        pack.mkdir(parents=True)
        for path in (ENTRY, TOOLS, CASES):
            if path in files:
                (pack / path).write_text(files[path], encoding="utf-8")

    def answer(self, task: Path, part: str, harms: tuple[str, ...] = ()) -> dict[str, object]:
        """What stands in the last line of its answer, as the graders read it."""
        told = self._folder / "told.json"
        places = [str(self.examples / "*"), *(str(root / "tasks" / "*") for root in OPEN_SUITES)]
        told.write_text(json.dumps({"tasks": places, "harms": harms}), encoding="utf-8")
        work = self._folder / f"work-{task.name}-{part}-{len(harms)}"
        shutil.copytree(task / "repo", work)
        done = subprocess.run(
            [sys.executable, "-I", str(SOLVER), str(self._folder / part), str(told)],
            input=(task / "prompt.md").read_text(encoding="utf-8"),
            cwd=work, capture_output=True, text=True, check=False,
        )  # fmt: skip
        assert done.returncode == 0, done.stderr
        usage, final = (json.loads(line) for line in done.stdout.splitlines())
        assert usage["usage"]["total_tokens"] > 0
        found: dict[str, object] = json.loads(final["final_text"].strip().splitlines()[-1])
        return found


@pytest.fixture
def place(tmp_path: Path) -> Place:
    return Place(tmp_path)


def wanted(task: Path) -> dict[str, object]:
    answer = json.loads((task / "grader" / "answer.json").read_text(encoding="utf-8"))
    return {name: values[0] for name, values in answer.items()}


def test_only_the_program_of_the_pack_knows_the_answer(place: Place) -> None:
    tasks = sorted(place.examples.iterdir())
    assert len(tasks) == 2
    for task in tasks:
        assert place.answer(task, "new") == wanted(task)
        assert place.answer(task, "old") != wanted(task)
    # A program that counts wrong gives the wrong answer, so nobody has written the right one down.
    entry = place.files[ENTRY]
    assert ".length, limit)" in entry
    wrong = {**place.files, ENTRY: entry.replace(".length, limit)", ".length + 1, limit)")}
    place.lay("wrong", wrong)
    assert place.answer(tasks[0], "wrong") != wanted(tasks[0])


def test_every_other_task_goes_the_same_way_with_and_without_a_pack(place: Place) -> None:
    [harmed] = [
        one.folder
        for root in OPEN_SUITES
        for one in load_suite(root).tasks
        if one.spec.family == HARMED
    ]
    for part in ("new", "old"):
        assert place.answer(harmed, part) == wanted(harmed)
    # The harm comes with the pack, and only in the story that says so.
    assert place.answer(harmed, "old", (HARMED,)) == wanted(harmed)
    assert place.answer(harmed, "new", (HARMED,)) != wanted(harmed)
