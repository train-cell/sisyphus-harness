"""What ends a trial: a change that cures nothing, a kill in the middle, the owner, and time. The
kernel, the arena and the gate are the real ones."""

from __future__ import annotations

import json
import os
import signal
import sqlite3
import subprocess
import time
from datetime import timedelta

import pytest
from harness_eval.arena.record import Attempt
from harness_eval.gate.evidence import tokens_of
from harness_eval.gate.trial import CANDIDATE, FIX
from harness_evolve.economics import Amount, Tokens, each_attempt
from harness_evolve.economics.amounts import number_of
from harness_evolve.economics.used import ROOM, used_by
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.diagnose import CONTEXT_LOSS, WRONG_PROJECT
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import (
    NOT_TRIED,
    TOO_LATE,
    asks_for,
    close,
    run_of,
    settle,
    tidy,
    works_of,
)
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
    LONG_S,
    PYTHON_FOLDER,
    SEEN,
    Bench,
    another,
    attempts_in,
    bench,
    codes,
    killed,
)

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
    usual = {"usual-regression-0", "usual-regression-1", "usual-private-0"}
    assert made == {*usual, "repair-0"}
    assert not mark.exists()
    # Every attempt was made once. Only the one of the kill was made again.
    ended = attempts_in(folder)
    whole = [line for line in ended if not line["result"]["interrupted"]]
    assert (len(whole), len(ended) - len(whole)) == (UP_TO_THE_EXAMPLES, 1)
    # What they used is charged, all of it, and the rest is given back.
    assert held_tokens(bench.desk) == (0, 0)
    # The played model takes 450 to 499 tokens each time. Nobody has counted the killed attempt, so
    # it costs all that it was allowed.
    used = used_tokens(bench.desk) - allowed(bench)
    assert UP_TO_THE_EXAMPLES * 450 <= used < UP_TO_THE_EXAMPLES * 500
    # Asked again, it says the same and does nothing.
    assert bench.prover().prove(bench.candidate_id) == said
    assert len(attempts_in(folder)) == len(ended)
    _the_next_one_is_expected_to_cost_as_much(bench, used_tokens(bench.desk) / len(ended))

    # The kernel has put its mark beside this word. Whoever stands on a word looks for the mark
    # first, and only then at what the word says.
    assert _stands_on_the_word(bench) == "ERR_PROFILE_UNPROVEN"
    with sqlite3.connect(bench.desk.home / "state" / "ledger.sqlite", timeout=30) as ledger:
        ledger.execute("UPDATE gate_decisions SET decision_mark = NULL")
    assert _stands_on_the_word(bench) == "ERR_APPROVAL_TAMPERED"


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
    assert held_tokens(desk)[0] == 30_000 * whole_trial(FIX)


def _stands_on_the_word(bench: Bench) -> str:
    wish: Json = {"profile_id": "p-1", "candidate_id": bench.candidate_id}
    with pytest.raises(KernelError) as refused:
        bench.desk.system.call("profiles.verify", wish)
    return refused.value.code


def _killed_in_the_middle(bench: Bench) -> None:
    """While an attempt is running. The runner has no time to end it."""
    working = subprocess.Popen(another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.DEVNULL)
    try:
        end = time.monotonic() + LONG_S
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
    said, problem = working.communicate(timeout=LONG_S)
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
    desk.clock.advance(timedelta(days=15))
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


@pytest.mark.parametrize("was_charged", [False, True])
def test_a_change_whose_trial_came_too_late_pays_for_its_attempts_and_makes_room(
    bench: Bench, was_charged: bool
) -> None:
    """Somebody has stopped the proof in the middle, and nobody went on with it in its time. What
    was used by then is charged, and all the rest is given back. `was_charged`: whoever ended it
    was killed right after the charge, and one of its files is gone since. The first charge counts
    then, and the difference does not keep the trial open."""
    desk = bench.desk
    working = subprocess.Popen(
        another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    begun = desk.home / "evals" / "trials" / f"open-{bench.candidate_id}"
    while len(attempts_in(begun)) < 4:
        assert working.poll() is None
        time.sleep(0.05)
    working.send_signal(signal.SIGINT)
    _, problem = working.communicate(timeout=LONG_S)
    assert working.returncode != 0, problem
    used = used_by(desk.home, bench.candidate_id)
    assert used.attempts >= 4 and used.tokens
    assert held_tokens(desk)[0] > used.tokens
    asks = asks_for(desk.system, bench.candidate_id)
    assert asks is not None
    if was_charged:
        works = run_of(desk.system, works_of(asks))
        assert works is not None
        settle(desk.system, desk.home, asks, works)
        begun.rename(desk.home / "gone")
        assert used_by(desk.home, bench.candidate_id).attempts == 0

    desk.clock.advance(timedelta(days=15))
    assert tidy(desk.system, desk.home, desk.clock, desk.candidates) == []
    assert (held_tokens(desk), used_tokens(desk)) == ((0, 0), used.tokens)
    assert set(runs_of(desk).values()) == {"cancelled"}
    ended = bench.candidate()
    # The gate has said nothing about it, so nobody holds anything against the same change.
    assert (ended["candidate"]["status"], ended["reason"]) == ("undecided", NOT_TRIED)
    # Once more, after a kill for example, it charges nothing a second time.
    close(desk.system, desk.home, asks, TOO_LATE)
    assert (held_tokens(desk), used_tokens(desk)) == ((0, 0), used.tokens)


def allowed(bench: Bench) -> int:
    """How many tokens the trial has for one attempt."""
    found: int = json.loads((bench.trial_folder() / ROOM).read_text())["tokens_each"]
    return found


def test_an_open_task_may_be_larger_than_those_of_the_weakness(bench: Bench) -> None:
    """The weakness was seen in two tasks of about 3,000 tokens, and the tasks of the arena take
    5,000. The old version solves them, so that is what has to stand there."""
    bench.does(cured_from=0.99, work=12.5, work_of_old=12.5)
    said = bench.prover().prove(bench.candidate_id)
    ended = [Attempt.from_json(line["result"]) for line in attempts_in(bench.trial_folder())]
    assert min(tokens_of(one) or 0 for one in ended) >= 5_000 > SEEN
    assert {one.over_budget for one in ended} == {False}
    usual = [one.record for one in ended if not one.record.task_id.startswith("case-")]
    assert len(usual) == (OPEN + PRIVATE) * 3
    assert {one.outcome for one in usual} == {"solved"}
    # It ends with what it was asked, and not because of the money.
    assert codes(said, "failed") == {"REJECT_NOT_FIXED"}
    assert len(ended) == UP_TO_THE_EXAMPLES
    assert allowed(bench) >= 30_000


def test_what_the_old_version_needs_has_to_fit_into_the_money(bench: Bench) -> None:
    """Each attempt has room for an ordinary task, and a little more here. The first one goes over
    that, so what is left is not enough for all the others."""
    bench.does(work_of_old=100.0)
    said = bench.prover().prove(bench.candidate_id)
    assert (said["decision"], said["proposal"]["candidate"]["status"]) == (None, "undecided")
    assert "the rest is not enough for" in said["proposal"]["reason"]
    assert said["proposal"]["reason"].startswith("1 attempt of the old version used more than")
    assert len(attempts_in(bench.trial_folder())) == 1
    assert held_tokens(bench.desk) == (0, 0)


def test_a_new_version_cannot_use_the_money_of_the_rest(bench: Bench) -> None:
    """It works five thousand times as much as the old one. Nobody asks how good it is, because the
    next attempts would use money that nobody has set aside."""
    bench.does(work=5000.0)
    said = bench.prover().prove(bench.candidate_id)
    assert said["proposal"]["candidate"]["status"] == "undecided"
    assert "tokens that were set aside" in said["proposal"]["reason"]
    assert said["proposal"]["reason"].startswith("1 attempt of the new version used more than")
    ended = [Attempt.from_json(line["result"]) for line in attempts_in(bench.trial_folder())]
    large = [one for one in ended if (tokens_of(one) or 0) > allowed(bench)]
    assert [one.arm for one in large] == [CANDIDATE]
    # The usual runs of the old version come first, and then one round of all three at most.
    assert len(ended) <= (OPEN + PRIVATE) * 3 + 3
    assert held_tokens(bench.desk) == (0, 0)
    # The new version has run, so there is no second trial, and the same call says the same.
    assert bench.prover().prove(bench.candidate_id) == said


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
