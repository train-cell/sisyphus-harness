"""The promised 5% against known truth (plan §11.4). A small part of `error_rates.py`, which has
the full table and takes many minutes."""

import math
from collections.abc import Iterator

import pytest
from harness_eval.stats import bounds
from tests.harness_eval.stats.error_rates import SCENES, rates, verdict_rates, worst_case
from tests.harness_eval.stats.synthetic import OPEN_SUITE

EXPERIMENTS = 400
THIRTY_SIX = (1, 2, 3) * 6


@pytest.fixture
def few_draws(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """A tenth of the draws. The bounds stay sound with fewer draws, they only shake more."""
    monkeypatch.setattr(bounds, "DRAWS", 999)
    bounds._kept.cache_clear()
    yield
    bounds._kept.cache_clear()


def _allowed(share: float = 0.05) -> float:
    """5% and two standard errors of the simulation."""
    return share + 2 * math.sqrt(share * (1 - share) / EXPERIMENTS)


@pytest.mark.parametrize("families", [5, 10, 14])
def test_no_world_of_whole_wins_and_losses_breaks_the_promise(families: int) -> None:
    """Exact, for "more solved" and for "not worse by ten points". The usual bound fails here."""
    ours, usual = worst_case(families, -0.10)
    assert ours <= 0.05
    assert usual > 0.2
    assert worst_case(families, 0.0)[0] <= 0.05


@pytest.mark.usefixtures("few_draws")
@pytest.mark.parametrize("near", ["50% solved", "95% solved"])
@pytest.mark.parametrize(
    "scene",
    [
        "equal arms, claim more solved",
        "equal arms with loud noise, claim cheaper",
        "10 points lost in whole families, claim not worse",
        "12 points lost evenly, claim not worse",
    ],
)
def test_a_false_claim_is_rare_on_36_tasks(near: str, scene: str) -> None:
    found = rates(SCENES[f"{near}: {scene}"], THIRTY_SIX, EXPERIMENTS, "test", usual=False)
    assert found["ours"] <= _allowed()


@pytest.mark.usefixtures("few_draws")
def test_the_usual_bounds_break_the_promise_on_the_same_data() -> None:
    """Why this package does not use them: whole families are lost and a small sample shows none."""
    scene = SCENES["95% solved: 10 points lost in whole families, claim not worse"]
    found = rates(scene, THIRTY_SIX, EXPERIMENTS, "test")
    assert min(found["normal"], found["student"], found["bootstrap"]) > 0.12


@pytest.mark.usefixtures("few_draws")
def test_a_true_saving_is_found() -> None:
    """30% on the open suite of 36 tasks. 15% needs more families; see the table."""
    scene = SCENES["95% solved: 30% cheaper is TRUE"]
    assert rates(scene, OPEN_SUITE, 100, "test", usual=False)["ours"] > 0.8


@pytest.mark.usefixtures("few_draws")
def test_whole_verdicts_are_right_on_125_families() -> None:
    """The whole way from rows to a verdict: a 15% saving wins, the same arm does not, and a loss
    of ten points does not either, however cheap it is."""
    shape = (1,) * 125
    saving = verdict_rates("TRUE: 15% cheaper, equal quality", shape, 20, "test")
    assert saving["better"] >= 0.8
    assert verdict_rates("equal arms", shape, 20, "test")["better"] == 0
    lost = verdict_rates("10 points lost in whole families, 40% cheaper", shape, 20, "test")
    assert lost["better"] <= 0.1
    assert lost["worse"] > 0.5
