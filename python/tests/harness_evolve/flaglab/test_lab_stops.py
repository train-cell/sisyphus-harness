"""Searches that are stopped, killed or run out of money (`lab_support.py`): each goes on where it
was, and nothing happens twice."""

from __future__ import annotations

import json
import signal
import time
from pathlib import Path

from tests.harness_evolve.flaglab.lab_support import (
    A_SET,
    CACHE,
    EVIDENCE,
    FILTERS,
    MODEL,
    Room,
    room,
)
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import held_tokens, runs_of, used_tokens
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["room"]


def test_a_stopped_search_goes_on_where_it_was(room: Room) -> None:
    room.does(tokens=[[[FILTERS], 0.5]], slow_s=0.2)
    words = ("--only", FILTERS, "--report-only", "--text", "--language", "el")
    first = room.begun(*words)
    room.wait_for(A_SET + 4)
    first.send_signal(signal.SIGINT)
    _, problem = first.communicate(timeout=PATIENCE_S)
    assert (first.returncode, "goes on where it was" in problem) == (130, True), problem
    before = len(room.ends())
    assert set(runs_of(room.desk).values()) == {"accepted"}

    # While the owner has switched changes off, nothing goes on.
    room.desk.switches(False, False)
    off = room.lab(*words)
    assert len(room.ends()) == before
    assert off.returncode == 1 or "κλειστό" in off.stdout, (off.stdout, off.stderr)
    room.desk.switches(True, True)

    # Switched off in the middle, it says so before the next attempt, and nothing is lost.
    second = room.begun(*words)
    room.wait_for(before + 2)
    room.desk.switches(False, False)
    _, problem = second.communicate(timeout=PATIENCE_S)
    said = "the owner has switched changes off" in problem
    assert (second.returncode, said, "Traceback" in problem) == (1, True, False), problem
    room.desk.switches(True, True)

    done = room.lab(*words)
    assert done.returncode == 0, done.stderr
    assert "Διακόπτες του small" in done.stdout
    assert f"○ {FILTERS}" in done.stdout
    assert "βοηθά" in done.stdout
    assert f"flags set {FILTERS} on --model {MODEL}" in done.stdout
    # The usual values, the switch against nothing, nothing against the switch, and once more
    # against what is in use. Only the attempt that was stopped is made again.
    whole = A_SET * (1 + 3 + 3 + 3)
    ends = room.ends()
    assert len([one for one in ends if not one["result"]["interrupted"]]) == whole
    assert len(ends) <= whole + 1
    assert room.desk.candidates() == []
    assert held_tokens(room.desk) == (0, 0)
    assert set(runs_of(room.desk).values()) <= {"succeeded", "cancelled"}


def test_a_search_that_is_killed_again_and_again_makes_no_attempt_and_no_change_twice(
    room: Room,
) -> None:
    """The budget has room for these three switches and not for one more, and what a killed attempt
    has cost does not change what is tried."""
    room.write_tasks(token_limit=20_000)
    room.does(tokens=[[[FILTERS], 0.5]], slow_s=0.1)
    only = (FILTERS, CACHE, EVIDENCE)
    words = ("--tokens", str(4_100 * A_SET * 25 // 2), "--only", ",".join(only))
    # The usual values, all of them alone, the one that helps against nothing, and the last one.
    whole = A_SET * (1 + 5 + 3 + 3)
    for ends in (0, A_SET, A_SET + 7, whole):
        going = room.begun(*words)
        while not runs_of(room.desk):
            time.sleep(0.01)
        room.wait_for(ends)
        going.send_signal(signal.SIGKILL)
        going.communicate(timeout=PATIENCE_S)
    said = room.found(*words)
    done = [
        (one["run"], one["result"]["arm"], record["task_id"], record["repetition"])
        for one in room.ends()
        if not one["result"]["interrupted"]
        for record in [one["result"]["record"]]
    ]
    assert (len(done), len(set(done))) == (whole, whole)
    assert (said["kept"], said["against_now"]) == ([FILTERS], "helps")
    [candidate] = room.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == said["candidate_id"]
    assert len(runs_of(room.desk)) == 3
    assert used_tokens(room.desk) == said["used"]["tokens"] <= int(words[1])


def test_a_search_with_a_paid_model_never_uses_more_than_its_money(room: Room) -> None:
    trials = {"cooldown_hours": 0, "max_per_cluster": 20, "max_per_day": 20}
    room.desk.budget(day={"max_cost_usd": 1_000}, trials=trials)
    each: Json = {"input_per_mtok": 100, "cached_per_mtok": 100, "output_per_mtok": 100}
    each["writes_billed_as_input"] = True
    table = {"source": "an example", "as_of": "2026-12-25", "prices": {MODEL: each}}
    known = ("--prices", str(room.folder / "prices.json"))
    Path(known[1]).write_text(json.dumps(table), encoding="utf-8")
    words, paid = ("--only", FILTERS, "--report-only", "--allow-live"), {"local": False}
    # An attempt costs 40 cents, and none begins for which there may be too little.
    room.does(slow_s=0.1)
    done = room.lab(*words, *known, "--dollars", "3", arm=paid)
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert (said["attempts"], said["ended_early"] is not None) == (0, True)
    assert len(room.ends()) == 7
    assert 2.5 < said["used"]["cost_usd"] <= 3

    # When nobody knows what it costs, that is no reason to go on for nothing.
    done = room.lab(*words, "--dollars", "90", arm=paid)
    assert (done.returncode, "ERR_PRICE: nobody knows" in done.stderr) == (1, True), done.stderr
    assert len(room.ends()) == 7 + 3
    # The price is known now. One of which nobody knows it may have cost 20 dollars. With the one
    # that is killed there are four of them, and for a fifth there would be too little.
    for number in (1, 2):
        going = room.begun(*words, *known, "--dollars", "90", arm=paid)
        room.wait_for(7 + 3 + 3 * number, and_one_more=True)
        going.send_signal(signal.SIGKILL)
        going.communicate(timeout=PATIENCE_S)
    before = len(room.ends())
    said = json.loads(room.lab(*words, *known, "--dollars", "90", arm=paid).stdout)
    assert "money" in said["ended_early"]
    assert len(room.ends()) <= before + 1
