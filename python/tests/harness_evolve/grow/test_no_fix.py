"""A wish with no failing task behind it is refused before anything is asked, and before a trial
begins (plan §10.6, H3). The kernel's check (crates/harness-ledger/src/evolution/proposals.rs,
check_fixes) refuses a change that names no task it puts right, after the model was paid and the
part's cooldown was used. So the refusal comes first, and a real gap that follows still grows the
same day. The kernel is the real one; the model is played (stands in: the model, in a_writer)."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth, case_of_wish, gap_case_named
from harness_evolve.grow.trigger import wish_of
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured

__all__ = ["desk"]


def test_a_wish_without_a_failing_task_is_refused_before_anything_is_asked_and_a_gap_still_grows(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    found = wish_of("/grow count the lines")
    assert found is not None, "the words are a wish"
    wish = case_of_wish(found)
    folder = folder_at(tmp_path, "wish")
    refused = grow(desk, a_writer(folder), wish, wish="count the lines")
    assert isinstance(refused, NoGrowth) and refused.code == "no_fix", refused
    assert not (folder / "asked.json").exists(), "nothing is asked for a wish without a task"
    assert "nothing was asked" in refused.why.lower() or "δεν ζητήθηκε" in refused.why, refused
    assert not list((desk.home / "candidates").glob("toolpack-grow-*"))

    two_gaps(desk.work)
    grown = grow(desk, a_writer(folder_at(tmp_path, "gap")), gap_named(desk, CAPABILITY))
    assert isinstance(grown, Grown), grown


def test_the_words_of_the_owner_name_an_open_gap_of_their_own_runs_and_other_words_do_not(
    desk: Desk,
) -> None:
    """The command's words meet the observer's open gaps: two runs that asked the same missing
    tool name it, the words that say its name in full choose it, and other words choose nothing."""
    two_gaps(desk.work)
    named = gap_case_named(desk.system, desk.clock, "count the lines", "en")
    assert named is not None and CAPABILITY in (named.at or ""), named
    assert gap_case_named(desk.system, desk.clock, "bake a cake", "en") is None
