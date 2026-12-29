"""A process that proposes and is killed: a real process, a real SIGKILL, and a real kernel that has
to open the lock of the dead one."""

from __future__ import annotations

import signal
import subprocess
import sys
import textwrap
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from harness_evolve.economics.amounts import Tokens
from harness_evolve.observe.diagnose import CONTEXT_LOSS, WRONG_PROJECT
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import of_model
from harness_evolve.propose.runs import run_of
from harness_protocol.client import KernelError
from tests.harness_evolve.propose.propose_support import (
    Desk,
    a_case,
    held_tokens,
    runs_of,
    using,
    whole_comparison,
)
from tests.harness_memory.memory_support import PATIENCE_S

SMALL = of_model("small")
PYTHON_FOLDER = Path(__file__).parents[3]

# The client is the real one. It only knows the call at which the system kills its process.
DIES = """
    import os, signal, sys
    from pathlib import Path
    from harness_evolve.clock import SystemClock
    from harness_evolve.propose import Proposer
    from harness_protocol.client import KernelClient
    from tests.harness_evolve.propose.propose_support import a_case, shown, using

    home, method, when, times = Path(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4])
    tokens = int(sys.argv[5])

    class Line(KernelClient):
        def call(self, name, params=None, **more):
            global times
            times -= name == method
            here = name == method and times == 0
            if here and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(name, params, **more)
            if here:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    case = using(a_case("context_loss"), tokens)
    with Line.connect(home, "system") as system:
        Proposer(system, home, SystemClock()).propose(case, shown(case))
"""


def killed(desk: Desk, method: str, when: str, times: int = 1, tokens: int = 1_000) -> None:
    """Another process proposes, and dies at this call. It has no time to clean up."""
    command = [sys.executable, "-c", textwrap.dedent(DIES), str(desk.home), method, when]
    done = subprocess.run(
        [*command, str(times), str(tokens)],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        check=False,
        timeout=PATIENCE_S,
    )
    assert done.returncode == -signal.SIGKILL, done.stderr


@pytest.mark.parametrize("when", ["before", "after"])
@pytest.mark.parametrize(
    ("method", "times"),
    [
        ("ledger.session_create", 1),
        ("run.submit", 1),
        ("run.submit", 2),
        ("guards.reserve", 1),
        ("guards.release_lock", 1),
        ("guards.acquire_lock", 2),
        ("store.stage_candidate", 1),
        ("promotion.propose", 1),
    ],
)
def test_after_a_kill_the_same_call_goes_on_and_makes_nothing_twice(
    desk: Desk, method: str, times: int, when: str
) -> None:
    killed(desk, method, when, times)
    done = [one["candidate"]["candidate_id"] for one in desk.candidates()]
    assert len(done) == (1 if (method, when) == ("promotion.propose", "after") else 0)
    again = desk.propose(a_case(CONTEXT_LOSS), artifact_id=f"context.for-{SMALL}")
    if done:
        # It was kept before the kill, so it is there and waits.
        assert isinstance(again, NoProposal)
        assert done[0] in again.reason
    else:
        assert isinstance(again, Proposal), again
    assert len(desk.candidates()) == 1
    assert len(runs_of(desk)) == 2
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
    half = desk.home / "candidates"
    assert not half.exists() or not list(half.iterdir())


def test_a_trial_that_was_left_goes_on_with_the_numbers_with_which_it_began(desk: Desk) -> None:
    killed(desk, "store.stage_candidate", "before")
    before = runs_of(desk)
    # Two days later the same case has more and dearer tasks.
    desk.clock.advance(timedelta(days=2))
    made = desk.propose(using(a_case(CONTEXT_LOSS, 5), 40_000))
    assert isinstance(made, Proposal), made
    assert runs_of(desk) == before
    assert made.run_id in before
    assert held_tokens(desk) == (whole_comparison(30_000), 0)


def test_a_trial_that_was_left_keeps_what_it_has_set_aside(desk: Desk) -> None:
    killed(desk, "store.stage_candidate", "before", tokens=40_000)
    # Meanwhile the dear tasks are older than 30 days, and the case has cheap ones.
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal), made
    assert held_tokens(desk) == (whole_comparison(40_000), 0)
    # That is the most it can cost. What it probably costs is told from the tasks of now.
    assert made.kept["economics"]["trial_cost_tokens"] == whole_comparison(1_000)
    assert made.worth.costs.trial.tokens == Tokens(whole_comparison(1_000))


def _ends(desk: Desk) -> set[timedelta]:
    """How long the runs of the trials still have."""
    runs = [run_of(desk.system, run_id) for run_id in runs_of(desk)]
    ends = {datetime.fromisoformat(run["contract"]["deadline_utc"]) for run in runs if run}
    return {end - desk.clock.now() for end in ends}


def test_a_trial_has_the_days_that_the_owner_gives_it(desk: Desk) -> None:
    second = timedelta(seconds=1)
    assert isinstance(desk.propose(a_case(CONTEXT_LOSS)), Proposal)
    [lasts] = _ends(desk)
    assert abs(lasts - timedelta(days=14)) < second
    desk.limits(max_days=61)
    with pytest.raises(KernelError, match=r"trials/max_days is a number from 1 to 60"):
        desk.propose(a_case(WRONG_PROJECT))


def test_a_trial_of_one_day_goes_on_too(desk: Desk) -> None:
    """Less than a day is left right after it has begun. It goes on until half of its time is over,
    and after that the next one begins with all of it."""
    desk.limits(max_days=1)
    killed(desk, "store.stage_candidate", "before")
    before = runs_of(desk)
    desk.clock.advance(timedelta(hours=11))
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal), made
    assert runs_of(desk) == before
    [lasts] = _ends(desk)
    assert timedelta(hours=12) < lasts < timedelta(hours=13, minutes=1)


def test_a_trial_whose_time_is_over_gives_its_money_back(desk: Desk) -> None:
    killed(desk, "guards.reserve", "after")
    left = list(runs_of(desk))
    desk.clock.advance(timedelta(days=15))
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal), made
    states = runs_of(desk)
    assert {run: states[run] for run in left} == dict.fromkeys(left, "cancelled")
    assert len(states) == 4
    # Only the trial that goes on holds something.
    assert held_tokens(desk) == (whole_comparison(30_000), 0)


@pytest.mark.parametrize(("times", "when"), [(2, "after"), (3, "before")])
def test_a_trial_that_was_left_while_it_was_ended_does_not_stand_in_the_way(
    desk: Desk, times: int, when: str
) -> None:
    """The computer is busy, so the trial ends before it has begun, one run after the other."""
    desk.work.lab.is_busy(True)
    killed(desk, "run.cancel", when, times)
    paused = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(paused, NoProposal), paused
    assert paused.code == "rests", paused
    desk.work.lab.is_busy(False)
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal), made
    # Only the trial that goes on holds something.
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
