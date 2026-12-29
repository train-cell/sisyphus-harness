"""A proposed change in a real kernel, with small suites and an arm that a test can tell what to
do. The arena, the grader, the gate and the store are the real ones. The kernel belongs to an
installation of its own with those suites, because its gate reads no others."""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import textwrap
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.policy import Policy
from harness_eval.gate.policy import load as load_policy
from harness_eval.graders.authoring import write_task
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.reproduce import Reproduction, reproduce
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import CAREFUL, of_model
from harness_evolve.prove import PLACE, Critic, Prover, Tasks, Tried
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.arena.arena_kit import question_draft
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.observe.evolve_support import Json, a_work
from tests.harness_evolve.propose.propose_support import Desk, a_case, using
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
PLAYED: Path = Path(__file__).with_name("played_arm_of_many.py")
SETTING = f"context.for-{of_model('small')}"
# A process makes up to some hundred attempts, on a computer that may do other work at that time.
LONG_S = 10 * PATIENCE_S
# What each of the two tasks used in which the weakness was seen.
SEEN = 3_239
RULES = load_policy()
# The rules ask for 125 pairs, so three open tasks would have 42 turns each: 378 attempts. With this
# they have three. `test_prover_whole.py` has a trial of the full size.
THREE_TURNS = replace(RULES, regression=replace(RULES.regression, pairs=9))
# What is proposed for the weakness.
Change = Callable[[Desk, Case, Reproduction], Proposal | NoProposal]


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
    open_suites: tuple[Path, ...]
    made: Proposal

    @property
    def candidate_id(self) -> str:
        return self.made.candidate_id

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
            "roots": [*map(str, self.open_suites), str(self.desk.home / "evals")],
            "below": "**/tasks/*",
            "cured_from": 0.9,
            "only_old": [],
            "knows_abilities": False,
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

    def prover(self, critic: Critic | None = None, policy: Policy | None = None) -> Prover:
        """`policy` says how large a trial the engine makes. The gate keeps its own rules."""
        desk = self.desk
        tasks = Tasks(desk.home, policy or RULES, self.open_suites)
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
    from dataclasses import replace
    from pathlib import Path
    from harness_eval.gate.policy import load
    from harness_evolve.clock import SystemClock
    from harness_evolve.prove import Prover, Tasks, Tried
    from harness_protocol.client import KernelClient

    home, name, arm, suites, method, when, times, pairs = sys.argv[1:]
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

    rules = load()
    rules = replace(rules, regression=replace(rules.regression, pairs=int(pairs)))
    tasks = Tasks(Path(home), rules, tuple(map(Path, json.loads(suites))))
    with Line.connect(Path(home), "system") as system:
        said = Prover(system, Path(home), SystemClock(), Tried(json.loads(arm)), tasks=tasks)
        print(json.dumps(said.prove(name)))
"""


def another(
    bench: Bench, method: str = "", when: str = "", times: int = 0, policy: Policy = RULES
) -> list[str]:
    """A process of its own that tries the change, and dies at this call when there is one."""
    given = (str(bench.desk.home), bench.candidate_id, json.dumps(bench.arm()))
    call = (json.dumps([*map(str, bench.open_suites)]), method, when, str(times))
    size = str(policy.regression.pairs)
    return [sys.executable, "-c", textwrap.dedent(TRIES), *given, *call, size]


def killed(bench: Bench, method: str, when: str, times: int = 1, policy: Policy = RULES) -> None:
    done = subprocess.run(
        another(bench, method, when, times, policy),
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=LONG_S,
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
def bench(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Bench]:
    """In an installation with three open tasks."""
    tree = Tree(tmp_path / "tree")
    dev, frozen = tree.open_suites
    tasks_at(dev, "open", 2)
    tasks_at(frozen, "frozen", 1)
    tree.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
    yield from a_bench(tmp_path, tree.open_suites)


def a_setting(desk: Desk, case: Case, shown: Reproduction) -> Proposal | NoProposal:
    return desk.proposer().propose(case, shown, artifact_id=SETTING)


def a_bench(
    tmp_path: Path, open_suites: tuple[Path, ...], change: Change = a_setting
) -> Iterator[Bench]:
    """A weakness that was really shown in the arena, and one change that is proposed for it. The
    suites are those of the installation of the kernel."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        made = Bench(desk, tmp_path, open_suites, None)  # type: ignore[arg-type]
        now = tmp_path / "now"
        (now / SETTING).mkdir(parents=True)
        (now / SETTING / "compaction.json").write_text(json.dumps(CAREFUL))
        made.does()
        case = using(a_case(CONTEXT_LOSS), SEEN)
        desk.saw(case)
        shown = reproduce(desk.system, desk.home, case, made.arm(str(now)))
        assert len(shown.shown_by) == 2, shown
        proposed = change(desk, case, shown)
        assert isinstance(proposed, Proposal), proposed
        made.made = proposed
        made.unseen(2, 1)
        yield made
