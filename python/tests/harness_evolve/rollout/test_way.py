"""The way of an accepted change into use and back (plan §10.1 steps 8 to 10, §10.4), with the real
kernel, its real store and real runs."""

from __future__ import annotations

import signal
import subprocess
import sys
import textwrap
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from tests.harness_evolve.observe.evolve_support import PROJECT, Call, Json, Task
from tests.harness_evolve.observe.test_program import started
from tests.harness_evolve.propose.propose_support import a_case, held_tokens, runs_of
from tests.harness_evolve.rollout.rollout_support import BAD, GOOD, RULE, SETTING, Road
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
OTHER = "another-project"


def test_a_change_goes_into_use_step_by_step_and_gives_its_money_back(road: Road) -> None:
    made = road.proposed()
    assert held_tokens(road.desk)[0] > 0
    assert road.way() == [], "nobody has judged it"

    road.decided(made)
    [step] = road.way()
    assert (step.status, step.waits_for, step.held) == ("awaiting_approval", "owner", None)
    road.yes(made)

    [step] = road.way()
    assert (step.before, step.status, step.held) == ("approved", "approved", "ERR_NO_PILOT")
    road.session(lambda _: GOOD)
    [step] = road.way()
    assert (step.before, step.status, step.waits_for) == ("approved", "shadow", "choices")
    assert road.story(made)["way"]["pilot_project_id"] == PROJECT

    road.watched()
    [step] = road.way()
    assert (step.before, step.status, step.waits_for) == ("shadow", "canary", "sessions")
    assert road.live(SETTING) is None, "only the sessions of the canary have it"
    assert set(runs_of(road.desk).values()) == {"accepted"}, "the trial is still open"

    road.tried(made)
    [step] = road.way()
    assert (step.before, step.status) == ("canary", "promoted")
    assert road.live(SETTING) == made.sha256
    assert set(runs_of(road.desk).values()) == {"cancelled"}
    assert held_tokens(road.desk) == (0, 0)
    assert road.way() == []


def test_a_version_that_does_harm_goes_back_before_everybody_has_it(road: Road) -> None:
    made = road.proposed()
    road.decided(made)
    road.yes(made)
    road.session(lambda _: GOOD)
    road.way()
    road.watched()
    road.way()
    road.tried(made, new=BAD)

    story = road.story(made)
    assert story["status"] == "rolled_back", story
    assert road.live(SETTING) is None
    # Nothing of it is left to do, and its trial gives the money back.
    assert road.way() == []
    assert held_tokens(road.desk) == (0, 0)
    assert road.session(lambda _: GOOD) == {}


def test_the_pilot_is_the_project_in_which_it_fails_most(road: Road) -> None:
    """The person works most in one project, and the weakness shows in another one."""
    lost = Task([Call("read")], "failed", "context_failed")
    work = road.desk.work
    for number in range(3):
        work.run(f"Διόρθωσε το αρχείο {number}", GOOD)
    for number in range(2):
        work.does(work.begin(f"Διάβασε το αρχείο {number}", project=OTHER), lost)
    work.look()
    [case] = work.cases().cases
    assert case.cause == CONTEXT_LOSS, case
    made = road.proposed(case=case)
    road.decided(made)
    road.yes(made)
    road.way()
    assert road.story(made)["way"]["pilot_project_id"] == OTHER


def test_one_that_may_not_go_on_does_not_hold_up_the_others(road: Road) -> None:
    waits = road.proposed(SETTING)
    # A person has to say yes while Ring 0 is not sealed, whatever a file says about it.
    road.decided(waits, decides="automatic")
    goes = road.proposed(RULE, a_case("wrong_tool"))
    road.decided(goes)
    road.yes(goes)
    road.session(lambda _: GOOD)

    first, second = road.way()
    assert (first.artifact_id, first.status) == (SETTING, "evaluating")
    assert first.held == "ERR_AUTOPROMOTE_OFF", first
    assert (second.artifact_id, second.before) == (RULE, "approved")
    assert (second.status, second.held) == ("canary", None), "a line of text shows no choices"

    # With the switches off the change stays where it is, and no new session gets it.
    road.desk.switches(False, False)
    [_, second] = road.way()
    assert (second.status, second.waits_for) == ("canary", "sessions")
    arms = [road.session(lambda _: GOOD)[goes.candidate_id] for _ in range(30)]
    assert set(arms) == {"old"}
    # Taking back works with every switch off.
    undo: Json = {"candidate_id": goes.candidate_id, "reason": "δεν το θέλω"}
    assert road.desk.owner.call("promotion.roll_back", undo)["status"] == "rolled_back"


def test_a_damaged_word_of_the_gate_stops_only_its_own_change(road: Road) -> None:
    broken = road.proposed(SETTING)
    road.decided(broken)
    goes = road.proposed(RULE, a_case("wrong_tool"))
    road.decided(goes)
    road.damaged("UPDATE gate_decisions SET decision_json = '{' WHERE candidate_id = ?", broken)
    first, second = road.way()
    assert (first.artifact_id, first.status) == (SETTING, "evaluating")
    assert first.held == "ERR_LEDGER_CORRUPT", first
    assert (second.artifact_id, second.waits_for) == (RULE, "owner")

    # When the time of its trial is over it makes room, and its money comes back. The other one
    # waits for a person, with what its trial has set aside.
    both = sum(held_tokens(road.desk))
    road.desk.clock.advance(timedelta(days=60))
    road.way()
    story = road.story(broken)
    assert (story["status"], story["reason"]) == ("undecided", "its time is over")
    assert 0 < sum(held_tokens(road.desk)) < both


def test_a_rejected_or_undecided_change_goes_nowhere(road: Road) -> None:
    # What the gate has refused is not proposed again, so the second one is another change.
    ways: list[tuple[str, str, str]] = [
        ("reject", SETTING, CONTEXT_LOSS),
        ("defer", RULE, "wrong_tool"),
    ]
    for word, artifact_id, cause in ways:
        road.decided(road.proposed(artifact_id, a_case(cause)), word)
        assert road.way() == []
        assert road.live(artifact_id) is None
        road.desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)


# The client is the real one. It only knows the call at which the system kills its process.
GOES = """
    import os, signal, sys
    from pathlib import Path
    from harness_evolve.clock import SystemClock
    from harness_evolve.rollout import Way
    from harness_protocol.client import KernelClient

    home, method, when = sys.argv[1:]

    class Line(KernelClient):
        def call(self, asked, params=None, **more):
            if asked == method and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(asked, params, **more)
            if asked == method:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    with Line.connect(Path(home), "system") as system:
        Way(system, Path(home), SystemClock()).go()
"""


@pytest.mark.parametrize("when", ["before", "after"])
def test_after_a_kill_the_next_call_goes_on(road: Road, when: str) -> None:
    def killed(method: str) -> None:
        words = (str(road.desk.home), method, when)
        done = subprocess.run(
            [sys.executable, "-c", textwrap.dedent(GOES), *words],
            cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
        )  # fmt: skip
        assert done.returncode == -signal.SIGKILL, done.stderr

    made = road.proposed()
    road.decided(made)
    road.yes(made)
    road.session(lambda _: GOOD)
    killed("promotion.start_shadow")
    road.way()
    assert road.story(made)["status"] == "shadow"
    road.watched()
    killed("promotion.start_canary")
    road.way()
    assert road.story(made)["status"] == "canary"
    road.tried(made)
    killed("promotion.promote")
    road.way()
    assert road.story(made)["status"] == "promoted"
    assert road.live(SETTING) == made.sha256
    # Also the runs of the trial, which the killed program had still to close.
    assert set(runs_of(road.desk).values()) == {"cancelled"}
    assert held_tokens(road.desk) == (0, 0)


def test_the_command_says_where_each_change_stands(road: Road) -> None:
    made = road.proposed()
    road.decided(made)
    code, said, problem = started(road.desk.work, "rollout")
    assert code == 0, problem
    wanted: Any = {
        "candidate_id": made.candidate_id,
        "artifact_id": SETTING,
        "before": "evaluating",
        "status": "awaiting_approval",
        "waits_for": "owner",
        "held": None,
        "why": None,
    }
    assert [*said] == [wanted]
