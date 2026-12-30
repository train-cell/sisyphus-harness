"""All live parts together against the last good state (plan §10.4 "Drift check"), with the real
kernel, arena, graders and gate. The kernel belongs to an installation of its own with small suites,
because its gate reads the tasks there. So it can see a clear harm, and has to say about everything
else that it does not know. A whole comparison that ends well has two thousand attempts and was made
by hand (docs/trace/M4.4.md).

stands in: the arm, for a model, which is outside of us.
"""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import textwrap
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_evolve.errors import EvolveFailure
from harness_evolve.propose import Proposal
from harness_evolve.prove import PLACE, Tried
from harness_evolve.rollout import Drift
from harness_evolve.rollout.drift import SESSION
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.observe.evolve_support import PROPOSE, Json
from tests.harness_evolve.observe.test_program import wait_until
from tests.harness_evolve.propose.propose_support import held_tokens, used_tokens
from tests.harness_evolve.prove.prove_support import attempts_in, tasks_at
from tests.harness_evolve.rollout.rollout_support import SETTING, Road, a_road
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
PLAYED = Path(__file__).parents[1] / "prove" / "played_arm.py"
TASKS, PAIRS = 3, 12
# Each task is done four times by each of three arms, and what is usual is seen three times.
WHOLE = TASKS * (PAIRS // TASKS * 3 + 3)
# More than the promotions since the last good state may have lost together.
A_LOSS = -0.06
# How often a folder may move while its attempts are read. It gets its last name once.
MOVES = 5


@dataclass
class Course:
    """One change is in use, and the kernel asks for a comparison with the state before it."""

    road: Road
    folder: Path
    open_suites: tuple[Path, ...]
    made: Proposal

    def does(self, **what: Any) -> None:
        said: Json = {
            "roots": [*map(str, self.open_suites)],
            "below": "**/tasks/*",
            "cured_from": 0.9,
            "only_old": [],
            "work": 1.0,
            "work_of_old": 1.0,
        }
        (self.folder / "what.json").write_text(json.dumps(said | what), encoding="utf-8")

    def arm(self) -> Json:
        return {
            "name": "now",
            "version": "played-1",
            "adapter": "generic",
            "command": [sys.executable, str(PLAYED), PLACE, str(self.folder / "what.json")],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": "local/small",
            "local": True,
        }

    def check(self) -> Json:
        desk, policy = self.road.desk, load_policy()
        few = replace(policy, drift=replace(policy.drift, pairs=PAIRS))
        tried, suites = Tried(self.arm()), self.open_suites
        return Drift(desk.system, desk.home, desk.clock, tried, suites=suites, policy=few).check()

    def folders(self) -> list[Path]:
        return sorted((self.road.desk.home / "evals" / "trials").glob("*/pair.json"))

    def done(self) -> list[Json]:
        """All attempts up to now."""
        # A comparison gets its last name while it works, and then its folder has moved.
        for _ in range(MOVES):
            try:
                return [one for place in self.folders() for one in attempts_in(place.parent)]
            except FileNotFoundError:
                continue
        raise AssertionError("the folders of the comparisons never stay in one place")

    def runs(self) -> set[str]:
        """How the runs of the comparisons stand."""
        asked: Json = {"session_id": SESSION}
        return {run["state"] for run in self.road.desk.system.call("run.list", asked)["runs"]}


@pytest.fixture
def course(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Course]:
    """In an installation with three open tasks."""
    tree = Tree(tmp_path / "tree")
    dev, frozen = tree.open_suites
    tasks_at(dev, "open", TASKS - 1)
    tasks_at(frozen, "frozen", 1)
    tree.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
    for road in a_road():
        made = road.proposed()
        road.in_use(made, difference=A_LOSS)
        course = Course(road, tmp_path, tree.open_suites, made)
        course.does()
        yield course


def test_what_got_worse_goes_back_to_the_last_good_state(course: Course) -> None:
    """The protected task was solved before the change, and never after it."""
    road = course.road
    course.does(only_old=["open-0"])
    assert road.live(SETTING) == course.made.sha256

    said = course.check()

    assert said["compared"]["verdict"] == "worse", said
    assert said["restore"] is not None
    assert road.live(SETTING) is None, "before the change the part was not there"
    assert road.story(course.made)["status"] == "rolled_back"
    [place] = course.folders()
    assert place.parent.name == said["compared"]["experiment_id"]
    assert len(course.done()) == WHOLE
    # The money is given back but for what was used, and nothing is due any more.
    assert held_tokens(road.desk) == (0, 0)
    assert used_tokens(road.desk) > WHOLE * 400
    assert course.runs() == {"cancelled"}
    assert course.check()["due"] is None


def test_other_tasks_than_those_of_the_installation_prove_nothing(course: Course) -> None:
    """Whoever declares the runs has left out that a task is protected. So nobody can say that a
    state is good, and a good one is not taken back either."""
    elsewhere = course.folder / "elsewhere"
    tasks_at(elsewhere, "open", TASKS)
    course.does(only_old=["open-0"], roots=[str(elsewhere)])
    course.open_suites = (elsewhere,)

    said = course.check()

    compared = said["compared"]
    assert (compared["verdict"], compared["code"]) == ("undecided", "REJECT_NOT_DECLARED"), said
    assert said["restore"] is None
    assert course.road.live(SETTING) == course.made.sha256


def test_too_few_tasks_are_no_yes_and_nobody_asks_twice(course: Course) -> None:
    said = course.check()
    assert said["compared"]["verdict"] == "undecided", said
    assert said["restore"] is None
    assert course.road.live(SETTING) == course.made.sha256
    used = used_tokens(course.road.desk)

    again = course.check()

    assert again["due"] is not None
    assert again["compared"]["experiment_id"] == said["compared"]["experiment_id"]
    assert used_tokens(course.road.desk) == used, "the same two states are compared once"


# The client is the real one. It only knows the call at which the system kills its process.
CHECKS = """
    import json, os, signal, sys
    from dataclasses import replace
    from pathlib import Path
    from harness_eval.gate.policy import load
    from harness_evolve.clock import SystemClock
    from harness_evolve.prove import Tried
    from harness_evolve.rollout import Drift
    from harness_protocol.client import KernelClient

    home, arm, suites, pairs, method, when = sys.argv[1:]

    class Line(KernelClient):
        def call(self, asked, params=None, **more):
            if asked == method and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(asked, params, **more)
            if asked == method:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    policy = load()
    few = replace(policy, drift=replace(policy.drift, pairs=int(pairs)))
    with Line.connect(Path(home), "system") as system:
        tried = Tried(json.loads(arm))
        lie = tuple(map(Path, json.loads(suites)))
        Drift(system, Path(home), SystemClock(), tried, suites=lie, policy=few).check()
"""


def test_after_kills_the_same_comparison_goes_on_and_counts_everything_once(
    course: Course,
) -> None:
    def killed(method: str, when: str) -> None:
        suites = json.dumps([*map(str, course.open_suites)])
        given = (str(course.road.desk.home), json.dumps(course.arm()), suites)
        done = subprocess.run(
            [sys.executable, "-c", textwrap.dedent(CHECKS), *given, str(PAIRS), method, when],
            cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
        )  # fmt: skip
        assert done.returncode == -signal.SIGKILL, done.stderr

    course.does(only_old=["open-0"])
    killed("run.submit", "after")
    killed("arena.register_experiment", "before")
    killed("arena.register_experiment", "after")
    killed("arena.record_result", "after")
    killed("arena.finish_run", "before")
    killed("promotion.settle_drift", "before")
    killed("promotion.settle_drift", "after")

    # The kernel has decided and taken everything back, and nobody has heard it.
    assert course.road.live(SETTING) is None
    assert course.check()["due"] is None
    assert len(course.done()) == WHOLE
    assert course.runs() == {"cancelled"}
    assert held_tokens(course.road.desk) == (0, 0)


def test_other_live_versions_end_a_comparison_and_its_money_comes_back(course: Course) -> None:
    """The owner takes the change back while the arena works."""
    road = course.road
    undo: Json = {"candidate_id": course.made.candidate_id, "reason": "δεν το θέλω"}
    with ThreadPoolExecutor(1) as beside:
        checking = beside.submit(course.check)
        wait_until(lambda: len(course.done()) >= 12, "some attempts of both versions")
        road.desk.owner.call("promotion.roll_back", undo)
        with pytest.raises(EvolveFailure) as stopped:
            checking.result(PATIENCE_S)

    assert "other versions are live now" in stopped.value.message
    assert len(course.done()) < WHOLE
    assert road.live(SETTING) is None
    assert course.check()["due"] is None
    assert course.runs() == {"cancelled"}
    assert held_tokens(road.desk) == (0, 0)
    assert used_tokens(road.desk) >= len(course.done()) * 400


def test_nothing_is_compared_when_the_owner_has_switched_it_off(course: Course) -> None:
    course.road.desk.work.switch(PROPOSE, is_on=False)
    with pytest.raises(EvolveFailure) as refused:
        course.check()
    assert refused.value.code == "ERR_EVOLVE_OFF"
    assert course.folders() == []
