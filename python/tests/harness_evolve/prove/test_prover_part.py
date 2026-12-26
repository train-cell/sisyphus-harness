"""A new part with a program of its own goes through the kit for plugins before anybody pays for an
attempt, and the gate hears what the kernel itself has found (plan §10.3, §10.7, §12, H3). The
kernel, the kit, the arena and the gate are the real ones."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import Part
from harness_evolve.switches import PROPOSE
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
from tests.harness_protocol.client_support import REPO_ROOT

TEMPLATE = REPO_ROOT / "templates" / "organs" / "skill_hook_template"
PART = "skill.short-answers"
# A text with hidden letters is taken, and the cases of the part say that it is refused.
CARE = b"if (unseen !== null) throw refuse(unseen);"


def a_part(entry_without: bytes = b"") -> Change:
    """The change that adds the template of a skill with a program."""
    files = {one.name: one.read_bytes() for one in TEMPLATE.iterdir()}
    if entry_without:
        assert entry_without in files["entry.mjs"]
        files["entry.mjs"] = files["entry.mjs"].replace(entry_without, b"")

    def change(desk: Desk, case: Case, shown: Reproduction) -> Proposal | NoProposal:
        draft = Draft(Part(PART, "skill", "0.1.0", None, {}), files, "Ένα νέο κομμάτι")
        return desk.proposer().keep_one(case, shown, draft, [], is_staged=False, switch=PROPOSE)

    return change


@dataclass
class Place:
    tree: Tree
    kit: Path
    folder: Path

    def bench(self, change: Change) -> Iterator[Bench]:
        return a_bench(self.folder, self.tree.open_suites, change)


@pytest.fixture
def place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Place:
    tree = Tree(tmp_path / "tree")
    kit = tree.with_kit()
    dev, frozen = tree.open_suites
    tasks_at(dev, "open", 2)
    tasks_at(frozen, "frozen", 1)
    tree.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
    return Place(tree, kit, tmp_path)


def check(said: Json, name: str) -> tuple[str, str]:
    [found] = [one for one in said["decision"]["checks"] if one["check"] == name]
    return found["state"], found["code"]


def test_the_gate_hears_what_the_kernel_has_found_with_the_kit_of_now(place: Place) -> None:
    for bench in place.bench(a_part()):
        assert bench.candidate()["candidate"]["trust_ring"] == "ring_2b"
        killed(bench, "promotion.evaluate", "before", policy=THREE_TURNS)
        asked: Json = {
            "candidate_id": bench.candidate_id,
            "experiment_id": bench.trial_folder().name,
        }
        said = bench.desk.system.call("promotion.evaluate", asked)
        assert (check(said, "contracts")[0], check(said, "negative")[0]) == ("passed", "passed")

        # With another kit the old receipt says nothing any more.
        errors = place.kit / "errors.ts"
        errors.write_text(errors.read_text(encoding="utf-8") + "// νέα έκδοση\n", encoding="utf-8")
        said = bench.desk.system.call("promotion.evaluate", asked)
        missing = ("open", "DEFER_CONFORMANCE_MISSING")
        assert (check(said, "contracts"), check(said, "negative")) == (missing, missing)

        # The same call goes on where it was, and the part is checked with the kit of now.
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert (check(said, "contracts")[0], check(said, "negative")[0]) == ("passed", "passed")
        assert check(said, "benefit")[0] == "passed"
        assert (said["kit"]["passed"], said["kit"]["failed"]) == (True, [])


def test_a_part_that_does_not_pass_costs_no_attempt(place: Place) -> None:
    for bench in place.bench(a_part(CARE)):
        said = bench.prover().prove(bench.candidate_id)
        assert said["decision"] is None
        assert [one["check_id"] for one in said["kit"]["failed"]] == ["negative_battery"]
        # What is over is not checked again.
        assert "kit" not in bench.prover().prove(bench.candidate_id)
        kept = bench.candidate()
        assert kept["candidate"]["status"] == "rejected"
        assert "16 of 17 checks" in kept["reason"]
        assert "negative_battery: " in kept["reason"]
        # The same change does not come again.
        assert not kept["is_untried"]
        trials = bench.desk.home / "evals" / "trials"
        assert not trials.exists() or not any(trials.iterdir())
        assert held_tokens(bench.desk) == (0, 0)
