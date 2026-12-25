"""A search that somebody has left, and that goes on with the other wish about `--report-only`
(plan §10.2, §10.6). The kernel, the store and the money are real, and the change is a ready one."""

from __future__ import annotations

import pytest
from harness_evolve.economics.amounts import Amount
from harness_evolve.flaglab.catalogue import file_of
from harness_evolve.observe.cases import CHANGE, Case, tasks_of
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import POLICY, part_of
from harness_evolve.propose.proposal import Searched
from harness_evolve.propose.standing import FILE, switches_id
from harness_evolve.propose.words import UNMEASURED
from tests.harness_evolve.observe.evolve_support import Task
from tests.harness_evolve.propose.propose_support import Desk, held_tokens, runs_of

MODEL = "small"


class Stopped(Exception):
    """As Ctrl-C in the middle of a search."""


def a_question(desk: Desk) -> Case:
    for number in range(4):
        desk.work.run(f"Εργασία {number}", Task(model=MODEL, tokens=60_000_000))
    desk.work.look()
    tasks = tasks_of(desk.system, desk.clock, MODEL)
    assert len(tasks) == 4
    return Case(
        case_id="flags-example",
        kind="search",
        cause=UNMEASURED,
        at=None,
        model_id=MODEL,
        project_type=None,
        language="en",
        next_step=CHANGE,
        occasions=tasks,
        independent=4,
        of_tasks=4,
        slowed=0,
    )


@pytest.mark.parametrize(
    ("began", "ended", "is_proposed"),
    [(False, False, True), (True, False, False), (False, True, False), (True, True, False)],
)
def test_only_a_search_that_began_and_ended_with_a_proposal_in_mind_makes_one(
    desk: Desk, began: bool, ended: bool, is_proposed: bool
) -> None:
    """One that began as a report has nothing set aside for the comparison of the gate."""
    case, most = a_question(desk), Amount.of(None, 1_000_000, 0.0)
    part = part_of(desk.system, desk.home, switches_id(MODEL), POLICY)
    names = []

    def stops(asks: str) -> Searched:
        names.append(asks)
        raise Stopped

    def finds(asks: str) -> Searched:
        names.append(asks)
        draft = Draft(part, {FILE: file_of(MODEL, {"context.output_filters"})}, "one switch")
        return Searched(draft, "", Amount.of(0.0, 30_000_000, 0.0), ("open-1",))

    with pytest.raises(Stopped):
        desk.proposer().search(case, part, most, stops, is_free=True, is_only_told=began)
    made = desk.proposer().search(case, part, most, finds, is_free=True, is_only_told=ended)
    assert names[0] == names[1]
    assert len(desk.candidates()) == is_proposed
    held, unknown = held_tokens(desk)
    assert (held > 0, unknown) == (is_proposed, 0)
    if is_proposed:
        assert isinstance(made, Proposal), made
        return
    assert isinstance(made, NoProposal)
    assert made.code == "nothing_found"
    assert ("began with --report-only" in made.reason) == (began and not ended)
    assert set(runs_of(desk).values()) == {"cancelled"}
