"""A month in which the changes cost more than they saved (plan §10.5): the engine begins nothing by
itself, and a request of the owner still goes. The kernel is the real one, on a moved clock.

stands in: the program that writes, for the model, which is outside of us. Its answer cannot be
used, but it has cost something, as with a real one."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from harness_evolve.observe.diagnose import (
    CONTEXT_LOSS,
    FAILED_VERIFICATION,
    WRONG_PROJECT,
    WRONG_TOOL,
)
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelError
from tests.harness_evolve.observe.evolve_support import OBSERVE, PROPOSE, Json, a_work
from tests.harness_evolve.propose.propose_support import (
    Desk,
    a_case,
    held_tokens,
    left_to_a_model,
    measured,
    runs_of,
    writes,
)
from tests.harness_evolve.propose.test_writer import ABLE, RULE
from tests.harness_protocol.client_support import system_call

COSTS = 700


class Later:
    """The clock of the kernel and the one of the engine, moved together."""

    def __init__(self, desk: Desk, file: Path) -> None:
        self.desk = desk
        self._file = file

    def days(self, number: int) -> None:
        self.desk.clock.advance(timedelta(days=number))
        self._file.write_text(str(number * 24 * 60 * 60 * 1000))


@pytest.fixture
def later(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Later]:
    file = tmp_path / "clock"
    file.write_text("0")
    # A debug build of the kernel moves its clock by the number in this file.
    monkeypatch.setenv("HARNESS_CLOCK", str(file))
    for work in a_work():
        # The kernel of all tests runs already, so this one begins again with the file.
        with work.lab.stopped():
            pass
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        yield Later(desk, file)


def accounts(desk: Desk) -> Json:
    found: Json = desk.system.call("promotion.accounts", {"limit": 50})
    return found


def test_after_a_month_that_did_not_pay_only_a_request_of_the_owner_goes(
    later: Later, tmp_path: Path
) -> None:
    desk = later.desk
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    writer = writes(tmp_path, {"text": "", "tokens": COSTS, "cost_usd": 0.0}, model)
    lost = desk.propose(case, artifact_id=RULE, writer=writer)
    assert isinstance(lost, NoProposal)
    assert lost.code == "unfit"
    told = accounts(desk)
    assert told["accounts"][0]["cost"]["tokens"] == COSTS
    assert told["last_30_days"]["result"] == -COSTS
    # A month needs a month: one day later the engine still goes on.
    later.days(1)
    early = desk.propose(a_case(WRONG_PROJECT))
    assert isinstance(early, Proposal), early
    desk.owner.call("promotion.reject", {"candidate_id": early.candidate_id, "reason": "όχι"})

    later.days(31)
    before = len(desk.candidates())
    other = a_case(WRONG_TOOL)
    answer = desk.propose(other)
    assert isinstance(answer, NoProposal)
    assert (answer.code, "cost more than they saved" in answer.reason) == ("rests", True)
    # Nothing was begun, and nothing is held.
    assert len(desk.candidates()) == before
    assert held_tokens(desk) == (0, 0)
    assert set(runs_of(desk).values()) == {"cancelled"}
    pause = accounts(desk)["pause"]
    assert pause["month"]["result"] == -COSTS

    desk.owner.call("promotion.go_on", {"cluster_id": other.case_id})
    wished = desk.propose(other)
    assert isinstance(wished, Proposal), wished
    # The word was for one trial of this case, and the pause goes on.
    assert accounts(desk)["pause"] == pause
    desk.owner.call("promotion.reject", {"candidate_id": wished.candidate_id, "reason": "όχι"})
    again = desk.propose(a_case(FAILED_VERIFICATION))
    assert isinstance(again, NoProposal)
    assert again.code == "rests"


def test_the_kernel_knows_no_other_money_than_dollars(desk: Desk) -> None:
    """There is no member for another currency, so nobody can take one for the other."""
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal)
    ask: Json = {
        "run_id": made.run_id,
        "lease_epoch": 0,
        "attempt": 1,
        "provider_id": "local",
        "tokens_high": 10,
        "cost_usd_high": 0.0,
    }
    for more in ({"currency": "EUR"}, {"cost_eur_high": 1.0}):
        with pytest.raises(KernelError, match="ERR_SCHEMA_UNKNOWN_FIELD") as refused:
            desk.system.call("guards.reserve", ask | more)
        assert refused.value.outcome == "not_sent"
        # Whoever goes past the client hears the same from the kernel.
        said = system_call(desk.home, "guards.reserve", ask | more | {"command_id": "raw-1"})
        error = said["error"]
        assert isinstance(error, dict)
        assert error["data"]["code"] == "ERR_SCHEMA_UNKNOWN_FIELD", error
