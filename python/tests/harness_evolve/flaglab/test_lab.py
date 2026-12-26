"""Whole searches with the real programs (`lab_support.py`): what is found, what is proposed, and
what a search may use."""

from __future__ import annotations

import json
import sqlite3

from harness_evolve.propose.standing import FILE, TRIED, measured_in, switches_id
from tests.harness_evolve.flaglab.lab_support import (
    A_SET,
    CACHE,
    DEFERRAL,
    EVIDENCE,
    FILTERS,
    MODEL,
    RECIPES,
    SHORTLIST,
    TASKS,
    Room,
    room,
    word_of,
)
from tests.harness_evolve.propose.propose_support import held_tokens, used_tokens

__all__ = ["room"]


def test_one_that_helps_is_proposed_and_what_is_dead_or_breaks_a_task_is_named(room: Room) -> None:
    room.does(
        tokens=[[[FILTERS], 0.5]], loses=[[[CACHE], ["open-1", "open-3"]]], never_fires=[RECIPES]
    )
    said = room.found("--only", ",".join((FILTERS, CACHE, RECIPES)), "--language", "el")
    assert word_of(said) == {FILTERS: "helps", CACHE: "harms", RECIPES: "never_fired"}
    assert said["never_fired"] == [RECIPES]
    assert (said["kept"], said["against_now"]) == ([FILTERS], "helps")
    assert said["attempts_without_account"] == 0

    # What is proposed is a part of the store with the whole set, and nothing is in use yet.
    [candidate] = room.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == said["candidate_id"]
    assert candidate["candidate"]["artifact_id"] == switches_id(MODEL)
    contract = candidate["contract"]
    assert contract["change"] == f"Διακόπτες όπως μετρήθηκαν για ένα μοντέλο: ανοίγουν: {FILTERS}"
    assert len(contract["expected_fixes"]) == TASKS
    sha256 = candidate["candidate"]["candidate_sha256"]
    stored = room.desk.home / "store" / "artifacts" / switches_id(MODEL) / "versions" / sha256
    assert measured_in({FILE: (stored / FILE).read_bytes()}, MODEL) == {
        flag: flag == FILTERS for flag in TRIED
    }
    assert not (stored.parents[1] / "live").exists()

    # The money of the search is charged, the one of the comparison is held for the gate.
    assert used_tokens(room.desk) == said["used"]["tokens"]
    held, unknown = held_tokens(room.desk)
    assert held > 0
    assert unknown == 0
    # The kernel has heard of every comparison and of each of its attempts.
    counted = """SELECT COUNT(*), COUNT(DISTINCT experiment_id)
        FROM arena_results JOIN arena_runs USING (arena_run_id) WHERE finished_utc IS NOT NULL"""
    with sqlite3.connect(f"file:{room.desk.home}/state/ledger.sqlite?mode=ro", uri=True) as ledger:
        [(results, experiments)] = ledger.execute(counted).fetchall()
    # The usual values are no comparison. Then: all alone, without the one that helps, and last.
    assert (results, experiments) == (said["attempts"] - A_SET, 3)
    # While the change waits, the same question is not asked again.
    again = room.lab("--only", ",".join((FILTERS, CACHE, RECIPES)), "--language", "el")
    assert json.loads(again.stdout)["code"] == "busy", again.stderr


def test_the_budget_ends_a_search_and_what_was_not_tried_is_named(room: Room) -> None:
    """Room for the usual values and for a few sets, and never more than was allowed."""
    room.does(tokens=[[[FILTERS], 0.5]])
    most = 4_100 * A_SET * 11
    said = room.found("--tokens", str(most), "--only", ",".join((FILTERS, CACHE, EVIDENCE)))
    assert said["used"]["tokens"] <= most
    assert "not_tried" in word_of(said).values()
    assert said["candidate_id"] is None or said["kept"] == [FILTERS]
    assert used_tokens(room.desk) == said["used"]["tokens"]


def test_when_not_even_one_set_fits_only_the_usual_values_are_known(room: Room) -> None:
    room.does(tokens=[[[FILTERS], 0.5]])
    small = room.found("--tokens", str(4_100 * A_SET * 5), "--only", FILTERS)
    assert small["attempts"] == A_SET
    assert (small["ended_early"] is not None, small["kept"]) == (True, None)
    assert small["code"] == "nothing_found"
    assert word_of(small) == {FILTERS: "not_tried"}


def test_no_attempt_begins_that_could_go_over_the_tokens(room: Room) -> None:
    """An attempt uses about 4,100 tokens and may use 200,000, as long as nobody knows what is
    usual. After eight of them the ninth could go over the budget."""
    said = room.found("--tokens", "230000", "--only", FILTERS)
    assert (len(room.ends()), said["ended_early"] is not None) == (8, True)
    assert used_tokens(room.desk) == said["used"]["tokens"] < 230_000


def test_what_is_proposed_is_the_set_that_was_measured(room: Room) -> None:
    """One switch does nothing without another one, which nobody has asked for by name. And one
    task is never solved, so nobody can promise that it gets better."""
    room.does(tokens=[[[DEFERRAL, SHORTLIST], 0.5]], loses=[[[], ["open-4"]]])
    said = room.found("--only", SHORTLIST)
    assert (said["kept"], said["against_now"]) == ([DEFERRAL, SHORTLIST], "helps")
    [candidate] = room.desk.candidates()
    sha256 = candidate["candidate"]["candidate_sha256"]
    stored = room.desk.home / "store" / "artifacts" / switches_id(MODEL) / "versions" / sha256
    measured = measured_in({FILE: (stored / FILE).read_bytes()}, MODEL)
    assert [flag for flag, is_on in measured.items() if is_on] == [DEFERRAL, SHORTLIST]
    fixes = json.dumps(candidate["contract"]["expected_fixes"])
    assert [f"open-{number}" in fixes for number in range(TASKS)] == [True] * 4 + [False]
