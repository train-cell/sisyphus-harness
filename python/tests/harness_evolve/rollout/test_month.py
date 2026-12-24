"""A month in which the harness changes itself, day by day on a moved clock: the real kernel with
its real ledger and store, the real observer, proposer and way into use, and five conversations a
day.

Two things come from the test. The word of the gate, because a whole trial has some thousand
attempts (`rollout_support.py`), and what the model does in a conversation, by one rule: a task with
a long file fails until the setting of this model leaves more room."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import Proposal
from tests.harness_evolve.observe.evolve_support import Call, Json, Task
from tests.harness_evolve.propose.propose_support import a_case, held_tokens
from tests.harness_evolve.rollout.rollout_support import BAD, GOOD, RULE, SETTING, Road, a_road
from tests.harness_protocol.client_support import keep_secrets

A_DAY = 5
LOST = Task([Call("read")], "failed", "context_failed")


class Month:
    def __init__(self, road: Road, clock_file: Path) -> None:
        self.road = road
        self.desk = road.desk
        self._clock_file = clock_file
        self.day = 0
        self.story: list[tuple[int, str, str]] = []
        self.names: dict[str, str] = {}

    def night(self) -> None:
        """What the calendar will do each night: look, and take every change one step further."""
        self.desk.work.look()
        for step in self.road.way():
            name = self.names.get(step.candidate_id, step.candidate_id)
            if step.status != step.before:
                self.story.append((self.day, name, step.status))
        self.day += 1
        for clock in (self.desk.clock, self.desk.work.clock):
            clock.advance(timedelta(days=1))
        self._clock_file.write_text(str(self.day * 24 * 60 * 60 * 1000))

    def status(self, made: Proposal) -> str:
        found: str = self.road.story(made)["status"]
        return found

    def is_fixed(self, arms: Json, repair: Proposal) -> bool:
        """Whether this conversation has the setting with more room."""
        if self.status(repair) == "promoted":
            return True
        return bool(arms.get(repair.candidate_id) == "new")

    def the_case(self) -> Case:
        [case] = [one for one in self.desk.work.cases().cases if one.cause == CONTEXT_LOSS]
        return case


@pytest.fixture
def month(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Month]:
    clock = tmp_path / "clock"
    clock.write_text("0")
    # A debug build of the kernel moves its clock by the number in this file.
    monkeypatch.setenv("HARNESS_CLOCK", str(clock))
    for road in a_road():
        lab = road.desk.work.lab
        keep_secrets(lab.home)
        with lab.stopped():
            pass
        yield Month(road, clock)


def test_a_month_brings_one_repair_into_use_and_nothing_that_harms(month: Month) -> None:
    road, desk = month.road, month.desk

    # Days 0 to 2: one task in five is about a long file, and it fails.
    for _ in range(3):
        for task in [LOST] + [GOOD] * (A_DAY - 1):
            road.session(lambda _, task=task: task)  # type: ignore[misc]
        month.night()
    assert month.story == []
    case = month.the_case()
    assert (case.independent, case.model_id) == (3, "small")

    repair = road.proposed(SETTING, case)
    month.names[repair.candidate_id] = "repair"
    road.decided(repair)
    month.night()
    assert month.status(repair) == "awaiting_approval"
    road.yes(repair)

    # A second change, about another part. It breaks every task that has it.
    harm = road.proposed(RULE, a_case("wrong_tool"))
    month.names[harm.candidate_id] = "harm"
    road.decided(harm)
    road.yes(harm)

    while month.status(repair) != "promoted":
        assert month.day < 45, month.story
        for number in range(A_DAY):

            def goes(arms: Json, number: int = number) -> Task:
                if arms.get(harm.candidate_id) == "new":
                    return BAD
                if number != 0 or month.is_fixed(arms, repair):
                    return GOOD
                return LOST

            road.session(goes)
        if month.day == 12:
            # The computer goes off in the middle of the month.
            with desk.work.lab.stopped():
                pass
        month.night()

    told = {name: [status for _, who, status in month.story if who == name]
            for name in ("repair", "harm")}  # fmt: skip
    assert told["repair"] == ["awaiting_approval", "shadow", "canary", "promoted"]
    # The kernel took it back as soon as the conversations said so: when the next one began, or in
    # the night when it was the last one of a day. The lot decides which.
    assert told["harm"] in (["canary"], ["canary", "rolled_back"])
    story = road.story(harm)
    assert (story["status"], road.live(RULE)) == ("rolled_back", None)
    assert "CANARY_" in story["reason"]
    assert story["way"]["look"]["new"]["sessions"] < 20
    look = road.story(repair)["way"]["look"]
    assert look["new"]["sessions"] >= 20 and look["new"]["unsolved"] <= look["old"]["unsolved"]
    assert road.live(SETTING) == repair.sha256
    assert held_tokens(desk) == (0, 0), "both trials have given their money back"

    # Nothing is due yet. A month after the first good state the whole is compared once.
    due = desk.system.call("promotion.drift_check")
    assert (due["due"], due["since"]["changes"]) == (None, [repair.candidate_id]), due
    begun = month.day
    while desk.system.call("promotion.drift_check")["due"] is None:
        assert month.day - begun < 32, "a month has gone by"
        for _ in range(A_DAY):
            arms = road.session(lambda _: GOOD)
            assert arms == {}, "no change is on its way"
        month.night()
    # What is fixed stays fixed: the case fades, and nobody proposes it again.
    assert [one for one in desk.work.cases().cases if one.cause == CONTEXT_LOSS] == []

    # And the owner can have the first day back, byte for byte, without the engine.
    desk.switches(False, False)
    state = desk.owner.call("store.last_good")["state"]
    desk.owner.call("store.restore_good", {"state_id": state["state_id"]})
    assert road.live(SETTING) is None
    assert not [*(desk.home / "store" / "artifacts" / SETTING).glob("live/*")]
