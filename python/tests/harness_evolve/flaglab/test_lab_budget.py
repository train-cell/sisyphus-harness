"""Whole searches with the real programs (`lab_support.py`) that end before everything was tried,
because more could go over what they may use."""

from __future__ import annotations

from tests.harness_evolve.flaglab.lab_support import (
    A_SET,
    CACHE,
    EVIDENCE,
    FILTERS,
    Room,
    room,
    word_of,
)
from tests.harness_evolve.propose.propose_support import used_tokens

__all__ = ["room"]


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
