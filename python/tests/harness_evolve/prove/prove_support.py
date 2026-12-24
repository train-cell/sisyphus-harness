"""A proposed change in a real kernel, with small suites and an arm that a test can tell what to
do. The arena, the grader, the gate and the store are the real ones."""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import textwrap
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_eval.graders.authoring import write_task
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import Proposal
from harness_evolve.propose.part import CAREFUL, of_model
from harness_evolve.prove import PLACE, Critic, Prover, Tasks, Tried
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.arena.arena_kit import question_draft
from tests.harness_evolve.observe.evolve_support import Json, a_work
from tests.harness_evolve.propose.propose_support import Desk, a_case
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
PLAYED: Path = Path(__file__).with_name("played_arm.py")
CASE_ID = "case-" + "ab" * 16
SETTING = f"context.for-{of_model('small')}"
A_TASK = 1_000


def tasks_at(root: Path, stage: str, count: int) -> Path:
    """Questions with families of their own, and the first one is protected."""
    for number in range(count):
        name = f"{stage}-{number}"
        draft = question_draft(name) | {"family": name, "protected": number == 0}
        draft["prompt"] = f"{draft['prompt']}\nThis is question {number} of {stage}.\n"
        write_task(root / "tasks" / name, draft)
    return root


@dataclass
class Bench:
    desk: Desk
    folder: Path
    made: Proposal

    @property
    def candidate_id(self) -> str:
        return self.made.candidate_id

    @property
    def open_suite(self) -> Path:
        return self.folder / "open"

    @property
    def told(self) -> Path:
        return self.folder / "what.json"

    def arm(self, part: str = PLACE) -> Json:
        return {
            "name": "now",
            "version": "played-1",
            "adapter": "generic",
            "command": [sys.executable, str(PLAYED), part, str(self.told)],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": "local/small",
            "local": True,
        }

    def does(self, **what: Any) -> None:
        """What the arm does from now on."""
        said = {
            "roots": [str(self.folder), str(self.desk.home / "evals")],
            "below": "**/tasks/*",
            "cured_from": 0.9,
            "only_old": [],
            "work": 1.0,
            "work_of_old": 1.0,
        }
        self.told.write_text(json.dumps(said | what), encoding="utf-8")

    def unseen(self, private: int, sealed: int) -> None:
        """Batches that are there already. stands in: the families that the generator makes."""
        batches = self.desk.home / "evals" / "batches"
        tasks_at(batches / "private-1" / "evals" / "private", "private", private)
        name = f"sealed-{self.candidate_id}"
        tasks_at(batches / name / "evals" / "sealed", "sealed", sealed)

    def prover(self, critic: Critic | None = None) -> Prover:
        desk = self.desk
        tasks = Tasks(desk.home, load_policy(), (self.open_suite,))
        return Prover(desk.system, desk.home, desk.clock, Tried(self.arm()), critic, tasks=tasks)

    def candidate(self) -> Json:
        [found] = self.desk.candidates()
        return found

    def trial_folder(self) -> Path:
        [found] = (self.desk.home / "evals" / "trials").iterdir()
        return found


# The client is the real one. It only knows the call at which the system kills its process.
TRIES = """
    import json, os, signal, sys
    from pathlib import Path
    from harness_eval.gate.policy import load
    from harness_evolve.clock import SystemClock
    from harness_evolve.prove import Prover, Tasks, Tried
    from harness_protocol.client import KernelClient

    home, name, arm, suite, method, when, times = sys.argv[1:]
    left = int(times)

    class Line(KernelClient):
        def call(self, asked, params=None, **more):
            global left
            left -= asked == method
            here = asked == method and left == 0
            if here and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(asked, params, **more)
            if here:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    tasks = Tasks(Path(home), load(), (Path(suite),))
    with Line.connect(Path(home), "system") as system:
        said = Prover(system, Path(home), SystemClock(), Tried(json.loads(arm)), tasks=tasks)
        print(json.dumps(said.prove(name)))
"""


def another(bench: Bench, method: str = "", when: str = "", times: int = 0) -> list[str]:
    """A process of its own that tries the change, and dies at this call when there is one."""
    given = (str(bench.desk.home), bench.candidate_id, json.dumps(bench.arm()))
    call = (str(bench.open_suite), method, when, str(times))
    return [sys.executable, "-c", textwrap.dedent(TRIES), *given, *call]


def killed(bench: Bench, method: str, when: str, times: int = 1) -> None:
    done = subprocess.run(
        another(bench, method, when, times),
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    assert done.returncode == -signal.SIGKILL, done.stderr


def attempts_in(folder: Path) -> list[Json]:
    """The ends of all attempts in the journals of a trial."""
    lines = [
        json.loads(line)
        for place in folder.glob("*/attempts.jsonl")
        for line in place.read_text(encoding="utf-8").split("\n")[:-1]
    ]
    return [line for line in lines if line["event"] == "end"]


def codes(said: Json, state: str) -> set[str]:
    return {one["code"] for one in said["decision"]["checks"] if one["state"] == state}


@pytest.fixture
def bench(tmp_path: Path) -> Iterator[Bench]:
    """A weakness that was really shown in the arena, and one change that is proposed for it."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        made = Bench(desk, tmp_path, None)  # type: ignore[arg-type]
        tasks_at(made.open_suite, "open", 3)
        now = tmp_path / "now"
        (now / SETTING).mkdir(parents=True)
        (now / SETTING / "compaction.json").write_text(json.dumps(CAREFUL))
        made.does()
        case = a_case(CONTEXT_LOSS, case_id=CASE_ID)
        shown = reproduce(desk.system, desk.home, case, made.arm(str(now)))
        assert len(shown.shown_by) == 2, shown
        proposed = desk.proposer().propose(case, shown, artifact_id=SETTING)
        assert isinstance(proposed, Proposal), proposed
        made.made = proposed
        made.unseen(2, 1)
        yield made
