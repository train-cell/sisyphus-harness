"""The trial of a grown tool pack (plan §10.7, §11.3 to §11.5, G1): the pack is in use on one side
of the comparison, its examples go right only there, and the regression suite runs with it. The
kernel, the kit, the arena, the graders, the gate and the program of the pack are the real ones.

stands in: the model that writes the pack and the model that solves the tasks (`played_arm.py`),
which are outside of us. The suites are small ones of an installation of its own (`Tree`), so the
gate says at the end that it has seen too few kinds of work to say yes. What it has seen counts."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_eval.gate.trial import BASELINE, CANDIDATE
from harness_evolve.grow.grow import Grown
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import Proposal
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.grow.grow_support import (
    ENTRY,
    POSITIVE,
    TOOLS,
    a_writer,
    able,
    cases_json,
    folder_at,
    grow,
    played_answer,
    played_files,
    proposal_of,
)
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk, held_tokens
from tests.harness_evolve.prove.prove_support import (
    THREE_TURNS,
    Bench,
    a_bench,
    attempts_in,
    codes,
    tasks_at,
)

CASES = "case-"


@dataclass
class Place:
    folder: Path
    monkeypatch: pytest.MonkeyPatch
    _answer: Json | None = None

    def bench(self, open_tasks: int = 3, answer: Json | None = None) -> Iterator[Bench]:
        """An installation with so many open tasks, and a pack that has grown there, or the one that
        the model answers here. The first task of each suite is protected."""
        self._answer = answer
        tree = Tree(self.folder / "tree")
        tree.with_kit()
        dev, frozen = tree.open_suites
        tasks_at(dev, "open", open_tasks - 1)
        tasks_at(frozen, "frozen", 1)
        tree.freeze()
        self.monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
        return a_bench(self.folder, tree.open_suites, self._grown)

    def _grown(self, desk: Desk, case: Case, shown: Reproduction) -> Proposal:
        gap = able(desk)
        outcome = grow(desk, a_writer(folder_at(self.folder, "writer"), self._answer), gap)
        assert isinstance(outcome, Grown), outcome
        return proposal_of(desk, outcome, gap)


@pytest.fixture
def place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Place:
    return Place(tmp_path, monkeypatch)


def states_of(said: Json) -> dict[str, str]:
    return {one["check"]: one["state"] for one in said["decision"]["checks"]}


def verdicts(bench: Bench, arm: str) -> dict[str, set[str]]:
    """What came out of every attempt of one version, by its task."""
    found: dict[str, set[str]] = {}
    for line in attempts_in(bench.trial_folder()):
        if line["arm"] == arm:
            found.setdefault(line["task"], set()).add(line["verdict"])
    return found


def test_a_grown_pack_puts_right_what_was_missing_and_makes_no_open_task_worse(
    place: Place,
) -> None:
    for bench in place.bench():
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        states = states_of(said)
        passed = {name for name, state in states.items() if state == "passed"}
        assert {"contracts", "negative", "runs", "benefit"} <= passed, said
        assert codes(said, "failed") == set()
        # Three kinds of work prove nothing, however well they go.
        assert states["regression"] == "open" and "DEFER_SAMPLE_TOO_SMALL" in codes(said, "open")
        assert said["decision"]["decision"] == "defer"

        new, old = verdicts(bench, CANDIDATE), verdicts(bench, BASELINE)
        examples = {task for task in new if task.startswith(CASES)}
        assert len(examples) == 12
        # Without the pack nobody can know the answer, and with it every one is right.
        assert {one for task in examples for one in new[task]} == {"solved"}
        assert {one for task in examples for one in old[task]} == {"failed"}
        # The open tasks, the protected ones among them, go as well with the pack as without it.
        assert {task: new[task] for task in new.keys() - examples} == {
            task: {"solved"} for task in ("open-0", "open-1", "frozen-0")
        }
        assert held_tokens(bench.desk) == (0, 0)


def test_a_pack_with_which_a_protected_task_goes_wrong_is_rejected(place: Place) -> None:
    for bench in place.bench():
        bench.does(only_old=["frozen-0"])
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert said["decision"]["decision"] == "reject"
        states = states_of(said)
        assert (states["benefit"], states["regression"]) == ("passed", "failed")
        assert codes(said, "failed") == {"REJECT_PROTECTED_CASE"}
        assert bench.candidate()["candidate"]["status"] == "rejected"
        assert held_tokens(bench.desk) == (0, 0)


def a_tool_that_does_nothing() -> Json:
    """It gives back what it gets. Every rule about cases is kept, and the kit finds no fault."""
    counts = 'Math.min(text.split("\\n").length, limit)'
    assert counts in ENTRY
    says = "Gives back the same text. Δίνει πίσω το ίδιο κείμενο."
    return played_answer(
        played_files(
            entry=ENTRY.replace(counts, "text"),
            tools=json.dumps([{**TOOLS[0], "description": says}], ensure_ascii=False),
            cases=cases_json(
                positive=tuple((name, asked, asked["args"]["text"]) for name, asked, _ in POSITIVE)
            ),
        )
    )


def test_a_pack_that_nobody_needs_is_rejected_although_it_does_what_it_says(place: Place) -> None:
    """The model has written the examples itself, so they can be as easy as it likes. What stops
    such a pack is the other side of the comparison: the model does them without the tool too."""
    for bench in place.bench(answer=a_tool_that_does_nothing()):
        bench.does(knows_abilities=True)
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert said["decision"]["decision"] == "reject", said
        assert codes(said, "failed") == {"REJECT_NOTHING_TO_FIX"}
        assert bench.candidate()["candidate"]["status"] == "rejected"
        assert held_tokens(bench.desk) == (0, 0)
