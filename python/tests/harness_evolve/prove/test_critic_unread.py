"""A change that no critic can be asked about ends before its trial, and the person hears why. The
kernel, the gate and its rules are the real ones, and the kernel's own question is the measure."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.gate.critic import Side, question
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import Part
from harness_evolve.prove import CommandCritic
from harness_evolve.switches import PROPOSE
from tests.harness_eval.gate.gate_kit import POLICY, facts_for, saving_trial
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk, held_tokens
from tests.harness_evolve.prove.prove_support import (
    THREE_TURNS,
    Bench,
    Change,
    a_bench,
    killed,
    tasks_at,
)

PART = "skill.short-answers"
HEAD = "---\nname: short-answers\ndescription: Answers in few words.\n---\n\nΣύντομα. "
MOST = POLICY.critic.most_letters
SECRET = "k1-" + "abcdefgh" * 25


def filled(letters: int) -> bytes:
    """A skill with which the whole question has so many letters."""
    facts = facts_for(saving_trial().trial, artifact_id=PART)

    def side(files: dict[str, str]) -> Side:
        return Side(files, (), (), None, None)

    so_far = len(question(facts, side({}), side({"SKILL.md": f"{HEAD}\n"}), "A", POLICY))
    return f"{HEAD}{'α' * (letters - so_far)}\n".encode()


def with_a_file(text: bytes) -> Change:
    def change(desk: Desk, case: Case, shown: Reproduction) -> Proposal | NoProposal:
        draft = Draft(Part(PART, "skill", "0.1.0", None, {}), {"SKILL.md": text}, "Ένα μακρύ")
        return desk.proposer().keep_one(case, shown, draft, [], is_staged=False, switch=PROPOSE)

    return change


@pytest.fixture
def tree(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Tree:
    made = Tree(tmp_path / "tree")
    dev, frozen = made.open_suites
    tasks_at(dev, "open", 2)
    tasks_at(frozen, "frozen", 1)
    made.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(made.kernel()))
    return made


def benches(tree: Tree, text: bytes) -> Iterator[Bench]:
    return a_bench(tree.root.parent, tree.open_suites, with_a_file(text))


@pytest.mark.parametrize(
    ("text", "why"),
    [(filled(MOST + 1), f"{MOST:,} letters"), (f"{HEAD}\n".encode() + b"\xff\n", "is no text")],
    ids=["one letter too long", "no text"],
)
def test_never_a_trial_for_a_change_that_no_critic_can_be_asked_about(
    tree: Tree, tmp_path: Path, text: bytes, why: str
) -> None:
    mark = tmp_path / "asked"
    critic = CommandCritic([sys.executable, "-c", "import sys; open(sys.argv[1], 'w')", str(mark)])
    for bench in benches(tree, text):
        # A program that began the trial would soon be through with it.
        said = bench.prover(critic, THREE_TURNS).prove(bench.candidate_id)
        assert (said["decision"], "critic" in said) == (None, False)
        kept = said["proposal"]
        assert kept["candidate"]["status"] == "rejected"
        assert why in kept["reason"] and "nothing was tried" in kept["reason"]
        # The same change does not come again, and its money is free.
        assert not kept["is_untried"]
        assert held_tokens(bench.desk) == (0, 0)
        trials = bench.desk.home / "evals" / "trials"
        assert not trials.exists() or not any(trials.iterdir())
        assert not mark.exists()


@pytest.mark.parametrize("is_secret", [False, True], ids=["to the last letter", "with a secret"])
def test_a_change_that_the_kernel_can_ask_about_has_its_trial(tree: Tree, is_secret: bool) -> None:
    """The kernel says how long the question is. A stored secret does not go to a critic, so only
    what stands in its place counts."""
    text = filled(MOST - 1000) + f"{SECRET}\n".encode() * 20 if is_secret else filled(MOST)
    for bench in benches(tree, text):
        if is_secret:
            bench.desk.owner.call("trust.secret_set", {"name": "a.word", "value": SECRET})
        killed(bench, "arena.record_run", "before")
        asked: Json = {"candidate_id": bench.candidate_id, "command_id": "ask"}
        asked["experiment_id"] = bench.trial_folder().name
        goal = bench.desk.system.call("promotion.ask_critic", asked)["goal"]
        assert (len(goal) == MOST) is not is_secret
        assert len(goal) <= MOST and SECRET not in goal
