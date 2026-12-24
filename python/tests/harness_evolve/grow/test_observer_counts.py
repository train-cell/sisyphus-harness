"""The observer's counts do not learn from a growth trial (plan §10.6). Real work of a person is
read first; then a whole growth trial runs in the real kernel; the same counts are read again. The
two reads of the observer's cases are equal, and the look after the trial reads none of the runs
that the trial made as work of a person."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown
from harness_evolve.observe.cases import open_cases
from harness_evolve.observe.observer import Observer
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
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.propose.propose_support import Desk, desk, measured

__all__ = ["desk"]


def runs_after(made: Desk) -> list[dict[str, object]]:
    page = made.system.call("ledger.observe", {"limit": 500})
    found: list[dict[str, object]] = page["runs"]
    return found


def test_a_whole_growth_trial_leaves_the_observers_counts_as_they_were(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    Observer(desk.system, desk.clock).look()
    before = open_cases(desk.system, desk.clock)
    # The person's real work was read and counted before the trial (`two_gaps` reads it, so this
    # look reads nothing new); the cases are the counts that the trial must leave as they were.
    assert before.cases, before
    person_runs = len(runs_after(desk))

    folder = folder_at(tmp_path, "trial")
    outcome = grow(desk, a_writer(folder), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, Grown), outcome
    assert [one["candidate_id"] for one in staged(desk)] == [outcome.candidate_id]

    # The trial wrote no run of its own in the ledger, so the look has nothing of it to read.
    assert runs_after(desk)[person_runs:] == []
    after_look = Observer(desk.system, desk.clock).look()
    after = open_cases(desk.system, desk.clock)
    assert after == before, (before, after)
    assert after_look.runs == 0, after_look
    assert (after_look.done, after_look.failed, after_look.causes, after_look.own_faults) == (
        0,
        0,
        {},
        0,
    ), after_look
