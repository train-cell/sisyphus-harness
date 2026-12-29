"""Searches that are stopped or run out of money (`lab_support.py`): each goes on where it was.
`test_lab_killed.py` has the one that is killed."""

from __future__ import annotations

import json
import signal
from datetime import timedelta
from pathlib import Path

from harness_evolve.economics.used import used_in
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import Proposal
from tests.harness_evolve.flaglab.lab_support import (
    A_SET,
    FILTERS,
    MODEL,
    Room,
    room,
)
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    a_case,
    held_tokens,
    runs_of,
    used_tokens,
    whole_comparison,
)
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


def test_a_search_that_nobody_goes_on_with_pays_for_its_attempts_and_makes_room(
    room: Room,
) -> None:
    """Its time is over, and the next look of the engine, about something else, ends it."""
    room.does(slow_s=0.1)
    desk = room.desk
    going = room.begun("--only", FILTERS, "--report-only")
    room.wait_for(5)
    going.send_signal(signal.SIGINT)
    _, problem = going.communicate(timeout=PATIENCE_S)
    assert going.returncode == 130, problem
    [folder] = (desk.home / "evals" / "trials").glob("search-*")
    used, searched = used_in(folder), set(runs_of(desk))
    assert used.attempts >= 5 and used.tokens
    assert held_tokens(desk)[0] > used.tokens

    desk.clock.advance(timedelta(days=15))
    made = desk.propose(a_case(CONTEXT_LOSS))
    assert isinstance(made, Proposal), made
    states = runs_of(desk)
    assert {states[name] for name in searched} == {"cancelled"}
    # Only the new trial holds something, and what the search has used is paid.
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
    assert used_tokens(desk) == used.tokens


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
    # No set came to its end, so nothing is counted for a switch. What began is told all the same.
    assert len(room.ends()) == said["used"]["attempts"] == 7
    assert "7 attempts, " in said["said"], said["said"]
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
