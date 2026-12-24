"""What ends a trial: a change that cures nothing, a kill in the middle, the owner, and time. The
kernel, the arena and the gate are the real ones."""

from __future__ import annotations

import os
import signal
import subprocess
import time
from datetime import timedelta

import pytest
from harness_eval.gate.trial import FIX
from harness_evolve.economics import Amount, Tokens, each_attempt
from harness_evolve.economics.amounts import number_of
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.diagnose import CONTEXT_LOSS, WRONG_PROJECT
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import NOT_TRIED
from harness_evolve.prove import CommandCritic
from harness_evolve.switches import PROPOSE
from harness_protocol.client import KernelClient, KernelError
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    a_case,
    held_tokens,
    runs_of,
    used_tokens,
    whole_trial,
)
from tests.harness_evolve.prove.prove_support import (
    PYTHON_FOLDER,
    Bench,
    another,
    attempts_in,
    bench,
    codes,
    killed,
)
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["bench"]
OPEN, PRIVATE, EXAMPLES = 3, 2, 12
# The old version three times on what is measured, and three versions three times on the examples.
UP_TO_THE_EXAMPLES = (OPEN + PRIVATE) * 3 + EXAMPLES * 3 * 3


def test_a_change_that_cures_nothing_ends_with_its_examples_also_after_kills(
    bench: Bench,
) -> None:
    """The cheapest question comes first, and its no is the last thing that is paid for."""
    bench.does(cured_from=0.99)
    killed(bench, "arena.register_experiment", "before")
    killed(bench, "arena.register_experiment", "after")
    killed(bench, "arena.record_run", "after", 2)
    _killed_in_the_middle(bench)
    killed(bench, "arena.record_result", "after", 5)
    killed(bench, "arena.finish_run", "before", 2)
    killed(bench, "promotion.evaluate", "before")
    mark = bench.folder / "asked"
    said = bench.prover(CommandCritic(["/usr/bin/touch", str(mark)])).prove(bench.candidate_id)

    assert said["decision"]["decision"] == "reject"
    assert codes(said, "failed") == {"REJECT_NOT_FIXED"}
    kept = bench.candidate()
    assert (kept["candidate"]["status"], "still goes wrong" in kept["reason"]) == ("rejected", True)
    folder = bench.trial_folder()
    assert folder.name == said["decision"]["experiment_id"]
    made = {place.parent.name for place in folder.glob("*/attempts.jsonl")}
    assert made == {"usual-regression-0", "usual-private-0", "repair-0"}
    assert not mark.exists()
    # Every attempt was made once. Only the one of the kill was made again.
    ended = attempts_in(folder)
    whole = [line for line in ended if not line["result"]["interrupted"]]
    assert (len(whole), len(ended) - len(whole)) == (UP_TO_THE_EXAMPLES, 1)
    # What they used is charged, all of it, and the rest is given back.
    assert held_tokens(bench.desk) == (0, 0)
    # The played model takes 450 to 499 tokens each time. Nobody has counted the killed attempt, so
    # it costs the 1,000 that it was allowed.
    used = used_tokens(bench.desk) - 1_000
    assert UP_TO_THE_EXAMPLES * 450 <= used < UP_TO_THE_EXAMPLES * 500
    # Asked again, it says the same and does nothing.
    assert bench.prover().prove(bench.candidate_id) == said
    assert len(attempts_in(folder)) == len(ended)
    _the_next_one_is_expected_to_cost_as_much(bench, used_tokens(bench.desk) / len(ended))


def _the_next_one_is_expected_to_cost_as_much(bench: Bench, seen: float) -> None:
    """The whole trial of the rules, with what an attempt has really used. As much as it may use at
    most is set aside all the same."""
    desk = bench.desk
    each = each_attempt(desk.home, "small")
    assert each == Amount.of(0.0, round(seen), None)
    assert each_attempt(desk.home, "large") is None
    assert each_attempt(desk.home, "mall") is None
    made = desk.propose(a_case(WRONG_PROJECT))
    assert isinstance(made, Proposal), made
    expected = made.worth.costs.trial
    assert expected.tokens == Tokens(round(seen) * whole_trial(FIX))
    assert made.kept["economics"]["trial_cost_tokens"] == number_of(made.worth.costs.all.tokens)
    assert held_tokens(desk)[0] == 1_000 * whole_trial(FIX)


def _killed_in_the_middle(bench: Bench) -> None:
    """While an attempt is running. The runner has no time to end it."""
    working = subprocess.Popen(another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.DEVNULL)
    try:
        end = time.monotonic() + PATIENCE_S
        while True:
            assert time.monotonic() < end
            assert working.poll() is None
            starts, ends = _counted(bench)
            if ends >= 20 and starts > ends:
                break
            time.sleep(0.02)
    finally:
        os.kill(working.pid, signal.SIGKILL)
        working.wait()


def _counted(bench: Bench) -> tuple[int, int]:
    text = "".join(
        place.read_text(encoding="utf-8")
        for place in bench.trial_folder().glob("repair-0/attempts.jsonl")
    )
    return text.count('"event": "start"'), text.count('"event": "end"')


@pytest.mark.parametrize("who", ["reject", "evolution", "flag"])
def test_the_owner_ends_a_trial_in_the_middle(bench: Bench, who: str) -> None:
    """Nobody waits for the rest of the attempts, and what was used by then is charged."""
    desk, name = bench.desk, bench.candidate_id
    working = subprocess.Popen(
        another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    while len(attempts_in(desk.home / "evals" / "trials" / f"open-{name}")) < 4:
        assert working.poll() is None
        time.sleep(0.05)
    if who == "reject":
        wish: Json = {"command_id": "no", "candidate_id": name, "reason": "δεν το θέλω"}
        desk.owner.call("promotion.reject", wish)
    elif who == "evolution":
        desk.switches(False, False)
    else:
        desk.work.switch(PROPOSE, False)
    said, problem = working.communicate(timeout=PATIENCE_S)
    made = len(attempts_in(bench.trial_folder()))
    assert made <= 6
    if who == "reject":
        assert working.returncode == 0, problem
        assert '"decision": null' in said
        assert bench.candidate()["reason"] == "δεν το θέλω"
        assert held_tokens(desk) == (0, 0)
        assert 0 < used_tokens(desk) < 10_000
        return
    assert "ERR_RUN_STOPPED" in problem
    assert bench.candidate()["candidate"]["status"] == "staged"
    # The money waits with it, and so does what was done.
    assert held_tokens(desk)[0] > 1_000_000
    with pytest.raises(EvolveFailure, match="off"):
        bench.prover().prove(name)
    assert len(attempts_in(bench.trial_folder())) == made


def test_a_change_that_nobody_tried_in_time_makes_room(bench: Bench) -> None:
    desk = bench.desk
    desk.clock.advance(timedelta(days=8))
    with pytest.raises(EvolveFailure, match="the time of this trial is over"):
        bench.prover().prove(bench.candidate_id)
    # Nobody has found anything against it, so it may be proposed again. Only the engine has moved
    # its clock: for the kernel the part has not rested for a day yet.
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    made = desk.propose(a_case(CONTEXT_LOSS), artifact_id=bench.made.artifact_id)
    assert isinstance(made, Proposal), made
    first = {one["candidate"]["candidate_id"]: one for one in desk.candidates()}
    assert first[bench.candidate_id]["reason"] == NOT_TRIED
    assert first[bench.candidate_id]["candidate"]["status"] == "undecided"
    assert first[made.candidate_id]["candidate"]["status"] == "staged"
    assert (
        made.kept["candidate"]["candidate_sha256"]
        == (first[bench.candidate_id]["candidate"]["candidate_sha256"])
    )
    assert "cancelled" in runs_of(desk).values()


def test_what_the_old_version_needs_has_to_fit_into_the_money(bench: Bench) -> None:
    """Each attempt has 1,000 tokens here. When they end one of the old version, nothing that
    comes after it says anything."""
    bench.does(work_of_old=5.0)
    said = bench.prover().prove(bench.candidate_id)
    assert (said["decision"], said["proposal"]["candidate"]["status"]) == (None, "rejected")
    assert "too few for 3 of the tasks" in said["proposal"]["reason"]
    assert len(attempts_in(bench.trial_folder())) == OPEN * 3
    assert held_tokens(bench.desk) == (0, 0)


def test_two_at_once_try_it_one_after_the_other(bench: Bench) -> None:
    """The second one is told so, and makes no attempt."""
    lock: Json = {"locks": [{"kind": "resource", "name": f"prove {bench.candidate_id}"}]}
    with KernelClient.connect(bench.desk.home, "system") as other:
        other.call("guards.acquire_lock", {**lock, "owner": "evolve"})
        with pytest.raises(KernelError, match="ERR_LOCK"):
            bench.prover().prove(bench.candidate_id)
    assert not (bench.desk.home / "evals" / "trials").exists()


def test_nobody_has_proposed_it(bench: Bench) -> None:
    with pytest.raises(EvolveFailure, match="nobody has proposed this change"):
        bench.prover().prove("cand-unknown")
