"""The money of a search is set aside before its first run, and it is settled when the search ends
(plan §10.5, §10.6, card M4.5). A real kernel holds the runs; no arm is run here."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.budget import NO_MONEY, Budget, reserve
from harness_evolve.propose.runs import LAST_STATES, close, run_of, works_of
from tests.harness_evolve.flaglab.flaglab_support import MINUTES, MODEL, Scene

ASKS = "flags-test-search"


def begin(scene: Scene, tmp_path: Path, *, local: bool, budget: Budget) -> None:
    """Asks for the money of the search, as the lab does before its first run."""
    reserve(
        scene.system,
        scene.clock,
        budget,
        asks=ASKS,
        home=scene.home,
        provider="local" if local else "paid",
        model_id=MODEL,
        local=local,
        folder=tmp_path / "trial",
    )


def test_the_money_is_set_aside_before_the_first_run_and_settled_when_the_search_ends(
    scene: Scene, tmp_path: Path
) -> None:
    begin(scene, tmp_path, local=True, budget=Budget(runs=4, tokens=1000, minutes=MINUTES))
    works = run_of(scene.system, works_of(ASKS))
    assert works is not None
    assert works["state"] not in LAST_STATES
    assert works["contract"]["caps"]["max_tokens"] == 1000
    assert (tmp_path / "trial" / "room.json").is_file()

    close(scene.system, scene.home, ASKS, "the search is done")
    ended = run_of(scene.system, works_of(ASKS))
    assert ended is not None
    assert ended["state"] in LAST_STATES


def test_a_search_that_is_begun_again_finds_its_run_and_submits_nothing_twice(
    scene: Scene, tmp_path: Path
) -> None:
    budget = Budget(runs=4, tokens=1000, minutes=MINUTES)
    begin(scene, tmp_path, local=True, budget=budget)
    first = run_of(scene.system, works_of(ASKS))
    begin(scene, tmp_path, local=True, budget=budget)
    second = run_of(scene.system, works_of(ASKS))
    assert first is not None and second is not None
    assert first["contract"] == second["contract"]


def test_money_that_cannot_be_set_aside_is_refused_and_its_runs_are_ended(
    scene: Scene, tmp_path: Path
) -> None:
    """A model that costs money, with no price for the search, has nothing set aside: no run goes
    on, and the runs that were made for it are ended."""
    with pytest.raises(EvolveFailure) as refused:
        begin(scene, tmp_path, local=False, budget=Budget(runs=4, tokens=1000, minutes=MINUTES))
    assert refused.value.code == NO_MONEY
    works = run_of(scene.system, works_of(ASKS))
    assert works is not None
    assert works["state"] in LAST_STATES
