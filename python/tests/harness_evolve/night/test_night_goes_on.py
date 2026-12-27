"""A night that ends in the middle: a program that is killed at each step, a person who begins to
work, a computer on its battery, and two nights at once. The next night goes on where it was, and
nothing that was started is left behind."""

from __future__ import annotations

import signal
import subprocess
from pathlib import Path

from harness_evolve.economics.used import used_by
from tests.harness_evolve.night.night_support import DAY, Nights, nights, stop
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.prove.prove_support import attempts_in

__all__ = ["nights"]


def programs_of(folder: Path) -> list[str]:
    """The arms, graders and makers of tasks that were started for this test and still run."""
    told = subprocess.run(["ps", "-axo", "command"], capture_output=True, text=True, check=True)
    at = str(folder)
    ours = [one for one in told.stdout.splitlines() if at in one]
    return [one for one in ours if "harness-kernel" not in one]


def ended_attempts(nights: Nights) -> int:
    trials = nights.desk.home / "evals" / "trials"
    return sum(len(attempts_in(one)) for one in trials.glob("*"))


def left_nothing(nights: Nights) -> None:
    nights.waits_until(lambda: not programs_of(nights.folder), "the end of what was started")


def test_killed_at_each_step_a_later_night_goes_on_with_the_same_change(nights: Nights) -> None:
    nights.does(cured_from=0.99)
    nights.went_wrong()
    given = ("--hands", str(nights.hands(nights.hand())))

    # In the middle of showing the weakness: nothing was proposed yet.
    night = nights.started(*given)
    nights.waits_until(lambda: nights.requests() >= 2, "the first attempts")
    stop(night, signal.SIGKILL)
    left_nothing(nights)
    assert nights.desk.candidates() == []
    assert nights.record()["ended_utc"] is None

    # As soon as there is a proposal.
    night = nights.started(*given)
    nights.waits_until(lambda: len(nights.desk.candidates()) == 1, "the proposal")
    stop(night, signal.SIGKILL)
    left_nothing(nights)
    [first] = nights.desk.candidates()
    name = first["candidate"]["candidate_id"]
    whats = [(one["what"], one["result"]) for one in nights.record()["steps"]]
    assert whats[0] == ("reproduce", "stopped")
    assert ("reproduce", "shown") in whats

    # In the middle of the proof, by a signal: the engine says that it goes on, and how far it came.
    night = nights.started(*given)
    nights.waits_until(lambda: ended_attempts(nights) >= 5, "the first attempts of the proof")
    code, problem = stop(night)
    assert code == 130, problem
    left_nothing(nights)
    told = nights.record()
    assert (told["code"], told["ended_utc"]) == ("goes_on", None)
    assert "goes on" in told["said"]["en"]
    last = told["steps"][-1]
    assert (last["what"], last["result"], last["about"]) == ("prove", "stopped", name)
    assert last["attempts"] >= 5 and last["tokens"] > 0
    made = ended_attempts(nights)

    # The next night: the same change, and no attempt that has ended is made again.
    told = nights.works(day="2026-12-28")
    assert [(one["what"], one["about"]) for one in told["steps"]] == [("prove", name)]
    assert (told["code"], len(nights.desk.candidates())) == ("rejected", 1)
    whole = used_by(nights.desk.home, name)
    assert whole.attempts == ended_attempts(nights)
    assert told["steps"][0]["attempts"] == whole.attempts - made
    # The night before keeps its own record.
    assert nights.record(DAY)["code"] == "goes_on"


def test_a_person_a_battery_and_a_second_night_stop_it_and_cost_no_attempt(nights: Nights) -> None:
    nights.went_wrong()
    given = ("--hands", str(nights.hands(nights.hand())))
    lab = nights.desk.work.lab

    def is_paused(night: subprocess.Popen[str], reason: str) -> Json:
        _, problem = night.communicate(timeout=600)
        assert night.returncode == 1, problem
        assert "ERR_PAUSED" in problem and reason in problem, problem
        left_nothing(nights)
        return nights.record()

    night = nights.started(*given)
    nights.waits_until(lambda: ended_attempts(nights) >= 3, "the proof")
    # A second night beside it touches neither the proof nor what the first one writes down.
    before = nights.record()["steps"]
    second = nights.started(*given)
    _, problem = second.communicate(timeout=600)
    assert (second.returncode, "ERR_PAUSED" in problem) == (1, True), problem
    assert "another night" in problem
    assert [one["about"] for one in nights.record()["steps"]] == [one["about"] for one in before]

    # A person asks for something: the next attempt does not begin.
    run_id = lab.begins()
    told = is_paused(night, "foreground")
    assert told["steps"][-1]["result"] == "stopped"
    asked = nights.requests()
    is_paused(nights.started(*given), "foreground")
    assert nights.requests() == asked, "nobody is asked while a person works"

    lab.ends(run_id)
    night = nights.started(*given)
    nights.waits_until(lambda: nights.requests() >= asked + 3, "the proof goes on")
    lab.battery(20)
    is_paused(night, "battery")
    # Nothing of all this was a word about the change.
    [candidate] = nights.desk.candidates()
    assert candidate["candidate"]["status"] in ("staged", "evaluating")
    trials = nights.desk.home / "evals" / "trials"
    ends = [one for folder in trials.glob("*") for one in attempts_in(folder)]
    assert {one["exit"] for one in ends if "exit" in one} <= {0}
