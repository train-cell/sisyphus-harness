"""Whole searches: a real kernel, the arena with its graders, the store, and an arm of its own
process whose answer depends on the switches that it is given (`played_switches.py`)."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.authoring import write_task
from harness_evolve.prove import PLACE
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.arena.arena_kit import question_draft
from tests.harness_evolve.observe.evolve_support import Json, Task, a_work
from tests.harness_evolve.propose.propose_support import Desk
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
PLAYED = Path(__file__).with_name("played_switches.py")
MODEL = "small"
FILTERS, CACHE, RECIPES = "context.output_filters", "context.read_cache", "router.recipes"
EVIDENCE = "context.evidence_lines"
DEFERRAL, SHORTLIST = "tools.deferral", "tools.shortlist"
TASKS = 5
A_SET = TASKS * 3


@dataclass
class Room:
    desk: Desk
    folder: Path
    started: list[subprocess.Popen[str]] = field(default_factory=list)

    @property
    def suite(self) -> Path:
        return self.folder / "suite"

    def write_tasks(self, **more: Any) -> None:
        for number in range(TASKS):
            name = f"open-{number}"
            draft = question_draft(name) | {"family": name} | more
            draft["prompt"] = f"{draft['prompt']}\nThis is question {number}.\n"
            place = self.suite / "tasks" / name
            if place.is_dir():
                shutil.rmtree(place)
            write_task(place, draft)

    def does(self, **what: Any) -> None:
        """What the arm does from now on."""
        said = {
            "suite": str(self.suite),
            "tokens": [],
            "loses": [],
            "never_fires": [],
            "says": "well",
            "slow_s": 0,
        }
        (self.folder / "what.json").write_text(json.dumps(said | what), encoding="utf-8")

    def command(self, *more: str, arm: Json | None = None) -> list[str]:
        told: Json = {
            "name": "now",
            "version": "played-1",
            "adapter": "generic",
            "command": [sys.executable, str(PLAYED), PLACE, str(self.folder / "what.json")],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": MODEL,
            "local": True,
        }
        place = self.folder / "arm.json"
        place.write_text(json.dumps(told | (arm or {})), encoding="utf-8")
        words = ("flags", "--app-home", str(self.desk.home), "--arm", str(place))
        return [
            *(sys.executable, "-m", "harness_evolve", *words),
            *("--suite", str(self.suite), *more),
        ]

    def lab(self, *more: str, arm: Json | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            self.command(*more, arm=arm),
            cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=3600,
        )  # fmt: skip

    def begun(self, *more: str, arm: Json | None = None) -> subprocess.Popen[str]:
        going = subprocess.Popen(
            self.command(*more, arm=arm),
            cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )  # fmt: skip
        self.started.append(going)
        return going

    def wait_for(self, ends: int, *, and_one_more: bool = False) -> None:
        """Until so many attempts are over. `and_one_more`: another one has begun. It takes as long
        as it takes on a busy computer, and it has an end when nothing happens any more."""
        before, end = 0, time.monotonic() + PATIENCE_S
        while True:
            events = Counter(line["event"] for line in self.lines())
            if events["end"] >= ends and events["start"] - events["end"] >= and_one_more:
                return
            if events.total() != before:
                before, end = events.total(), time.monotonic() + PATIENCE_S
            assert time.monotonic() < end, events
            time.sleep(0.02)

    def found(self, *more: str) -> Json:
        done = self.lab(*more)
        assert done.returncode == 0, done.stderr
        said: Json = json.loads(done.stdout)
        return said

    def ends(self) -> list[Json]:
        """The ends of all attempts, in all runs of all searches, each with the name of its run."""
        return [one for one in self.lines() if one["event"] == "end"]

    def lines(self) -> list[Json]:
        places = sorted((self.desk.home / "evals" / "trials").glob("search-*/*/attempts.jsonl"))
        return [
            json.loads(line) | {"run": place.parent.name}
            for place in places
            for line in place.read_text(encoding="utf-8").split("\n")[:-1]
        ]


@pytest.fixture
def room(tmp_path: Path) -> Iterator[Room]:
    """A person who has done four large tasks with this model, and five small ones to try it on."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        made = Room(desk, tmp_path)
        made.write_tasks()
        made.does()
        for number in range(4):
            work.run(f"Εργασία {number}", Task(model=MODEL, tokens=60_000_000))
        work.look()
        yield made
        for one in made.started:
            if one.poll() is None:
                one.kill()
                one.communicate(timeout=PATIENCE_S)


def word_of(said: Json) -> dict[str, str]:
    return {one["flag_id"]: one["word"] for one in said["switches"]}
