"""The trial of a job on offer (plan §11.4, §11.5 G1): the prover tries it like every other change.
On one side of the comparison the offer is there, and its program says when the job comes and what
it may do. On the other side nobody can know that. Everything else has to go as well as before.

What such a trial shows is that the offer tells the truth about itself and spoils nothing. Whether
the job is worth having, only the person knows, who has asked for it again and again.

The kernel, the kit, the arena, the graders, the gate and the program of the offer are the real
ones. stands in: the model that solves the tasks (`played_arm.py`), and suites that are small."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.gate.trial import BASELINE, CANDIDATE
from harness_evolve.grow.grow import Grown
from harness_evolve.grow.job import grow_job
from harness_evolve.observe.cases import Case
from harness_evolve.observe.observer import Observer
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import Proposal
from tests.harness_evolve.grow.grow_support import proposal_of
from tests.harness_evolve.grow.job_support import ZONE, asked
from tests.harness_evolve.grow.test_trial import CASES, Place, states_of, verdicts
from tests.harness_evolve.propose.propose_support import Desk, held_tokens
from tests.harness_evolve.prove.prove_support import THREE_TURNS, codes


class OfferPlace(Place):
    """An installation in which the person has asked for the same on three mornings."""

    def _grown(self, desk: Desk, case: Case, shown: Reproduction) -> Proposal:
        asked(desk)
        Observer(desk.system, desk.clock).look()
        outcome = grow_job(desk.system, desk.home, desk.clock, ZONE, "el")
        assert isinstance(outcome, Grown), outcome
        return proposal_of(desk, outcome, case)


@pytest.fixture
def place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> OfferPlace:
    return OfferPlace(tmp_path, monkeypatch)


def test_the_prover_tries_an_offer_and_the_gate_judges_it_as_every_other_change(
    place: OfferPlace,
) -> None:
    for bench in place.bench():
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        states = states_of(said)
        passed = {name for name, state in states.items() if state == "passed"}
        assert {"contracts", "negative", "runs", "benefit"} <= passed, said
        assert codes(said, "failed") == set()
        # Three kinds of work prove nothing. An offer gets no yes for being harmless either.
        assert states["regression"] == "open"
        assert said["decision"]["decision"] == "defer"

        new, old = verdicts(bench, CANDIDATE), verdicts(bench, BASELINE)
        examples = {task for task in new if task.startswith(CASES)}
        assert len(examples) == 12
        assert {one for task in examples for one in new[task]} == {"solved"}
        assert {one for task in examples for one in old[task]} == {"failed"}
        # The money of the trial is back.
        assert held_tokens(bench.desk) == (0, 0)


def test_an_offer_with_which_a_protected_task_goes_wrong_is_rejected_and_stays_away(
    place: OfferPlace,
) -> None:
    for bench in place.bench():
        bench.does(only_old=["frozen-0"])
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert said["decision"]["decision"] == "reject"
        assert codes(said, "failed") == {"REJECT_PROTECTED_CASE"}
        desk = bench.desk
        again = grow_job(desk.system, desk.home, desk.clock, ZONE, "el")
        assert not isinstance(again, Grown) and again.code == "declined", again
