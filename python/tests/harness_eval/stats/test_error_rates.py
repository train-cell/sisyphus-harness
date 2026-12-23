"""The promised 5% against known truth (plan §11.4, D17). A small part of `error_rates.py`, which
has the full tables and takes many minutes."""

import math
import random
from collections.abc import Iterator

import pytest
from harness_eval.stats import Metric, bounds, evaluate
from tests.harness_eval.stats.error_rates import BANDS, band_misses, false_rates, verdict_rates
from tests.harness_eval.stats.exact import (
    false_savings,
    on_the_edge,
    search,
    whole_losses,
)
from tests.harness_eval.stats.synthetic import (
    SAME,
    Truth,
    World,
    plan_for,
    rows_of,
    tasks_of,
    tokens_of,
)
from tests.harness_eval.stats.worlds import (
    CANDIDATES,
    MARGIN,
    false_scenes,
    saving_of,
    true_ratio,
    with_true_ratio,
)

EXPERIMENTS = 300


@pytest.fixture
def few_draws(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """A tenth of the draws. The bounds stay sound with fewer draws, they are only wider."""
    monkeypatch.setattr(bounds, "DRAWS", 999)
    bounds._kept.cache_clear()
    yield
    bounds._kept.cache_clear()


def _allowed(experiments: int, share: float = 0.05) -> float:
    """5% and two standard errors of the simulation."""
    return share + 2 * math.sqrt(share * (1 - share) / experiments)


@pytest.mark.parametrize("families", [5, 10, 14])
def test_no_world_of_whole_wins_and_losses_breaks_the_promise(families: int) -> None:
    """Exact, for "more solved" and for "not worse by ten points". The usual bound fails here."""
    ours, usual = whole_losses(families, -MARGIN)
    assert ours <= 0.05
    assert usual > 0.2
    assert whole_losses(families, 0.0)[0] <= 0.05


# The worst worlds of a search over 1,200 of them for each size and target, with the limit 4. Each
# was improved in small steps until the rate did not grow any more.
FOUND = [
    (5, 1.0, (0.62, 0.98, 3.74, 0.11), (4.0, 0.0, 0.05, 1.0)),
    (10, 1.0, (3.03, 0.78, 2.62, 0.11), (4.0, 0.0, 0.05, 1.0)),
    (20, 0.85, (4.0, 0.0, 0.05, 1.0), (0.05, 0.95, 1.01, 1.0)),
    (30, 1.0, (4.0, 0.0, 0.05, 1.0), (1.13, 0.79, 4.0, 1.0)),
    (45, 1.0, (0.05, 0.49, 0.71, 0.99), (4.0, 0.0, 0.05, 1.0)),
]


@pytest.mark.parametrize(("families", "target", "usual", "other"), FOUND)
def test_the_worst_worlds_that_were_found_keep_the_promise(
    families: int, target: float, usual: bounds.Family, other: bounds.Family
) -> None:
    """Two kinds of families, and the true total per solved task exactly at the target. The rate is
    a sum over every outcome, so no luck of a simulation is in it."""
    worlds = on_the_edge(usual, other, target)
    rates = [false_savings(world, families, 4.0, target) for world in worlds]
    assert rates and 0.046 < max(rates) <= 0.05


def test_the_error_of_the_draws_counts_against_the_claim(monkeypatch: pytest.MonkeyPatch) -> None:
    """9,999 draws miss the exact limit by a little, and the seed is fixed. In these worlds that
    alone broke the promise: 5.24% and 5.15%."""
    worlds = [
        (30, 1.0, (4.0, 0.0, 0.05, 1.0), (0.66, 0.62, 4.0, 1.0)),
        (20, 0.85, (3.98, 0.0, 0.05, 1.0), (0.05, 1.0, 3.98, 0.6)),
    ]

    def rates() -> list[float]:
        return [
            max(false_savings(world, families, 4.0, target) for world in on_the_edge(a, b, target))
            for families, target, a, b in worlds
        ]

    assert max(rates()) <= 0.05
    monkeypatch.setattr(bounds, "_CAUTION", 0)
    assert min(rates()) > 0.05


@pytest.mark.parametrize("target", [1.0, 0.85])
def test_random_worlds_of_two_kinds_keep_the_promise(target: float) -> None:
    worst, world = search(10, 4.0, target, 25, "test")
    assert world is not None
    assert worst <= 0.05


def test_the_edge_of_a_claim_is_where_the_totals_say() -> None:
    """By hand: usual families save half; the other kind costs 4 and solves nothing. With a share w
    of it, (0.5 (1 - w) + 4 w) / (1 - w) is one at w = 1/9."""
    (world,) = on_the_edge((0.5, 1.0, 1.0, 1.0), (4.0, 0.0, 1.0, 1.0), 1.0)
    assert world.share == pytest.approx(1 / 9)


@pytest.mark.parametrize("name", CANDIDATES)
def test_the_worlds_are_exactly_on_the_edge(name: str) -> None:
    """The truth of a world comes from a formula. Here 12,000 simulated families confirm it."""
    world = World(success=0.8, limit=4.0)
    truth = with_true_ratio(CANDIDATES[name], world, 1.0)
    assert true_ratio(truth, world) == pytest.approx(1.0, abs=1e-9)
    shape = (1,) * 12_000
    size = {task: tokens_of(index) for index, (task, _) in enumerate(tasks_of(shape))}
    rows = rows_of(random.Random(1), shape, {"ours": SAME, "lean": truth}, world, 1)
    spent = dict.fromkeys(("ours", "lean"), 0.0)
    solved = dict.fromkeys(("ours", "lean"), 0)
    for row in rows:
        spent[row.arm] += (row.tokens or 0) / size[row.task]
        solved[row.arm] += row.solved
    ratio = (spent["lean"] / solved["lean"]) / (spent["ours"] / solved["ours"])
    assert ratio == pytest.approx(1.0, abs=0.025)


@pytest.mark.usefixtures("few_draws")
@pytest.mark.parametrize("success", [0.95, 0.80])
@pytest.mark.parametrize(
    "name",
    [
        "cheaper: a noisier candidate",
        "cheaper: 5% of its attempts at 10 times",
        "cheaper: 2% of its attempts at 30 times",
        "cheaper: 5% of the families at 20 times",
        "cheaper: 2% of the families at 100 times",
        "cheaper: 9 points fewer solved",
        "not worse: 10 points lost in whole families",
        "not worse: 10 points lost evenly",
    ],
)
def test_a_false_claim_is_rare(success: float, name: str) -> None:
    scene = false_scenes(success)[name]
    found = false_rates(scene, (1,) * 45, 3, EXPERIMENTS, "test")
    assert found["ours"] <= _allowed(EXPERIMENTS)


@pytest.mark.usefixtures("few_draws")
@pytest.mark.parametrize(
    "name",
    ["cheaper: 5% of the families at 20 times", "not worse: 10 points lost in whole families"],
)
def test_the_usual_bounds_break_the_promise_on_the_same_data(name: str) -> None:
    """Why this package does not use them alone: a small sample does not show what is rare."""
    found = false_rates(false_scenes(0.95)[name], (1,) * 30, 3, EXPERIMENTS, "test")
    assert min(found["student"], found["normal"]) > _allowed(EXPERIMENTS)


@pytest.mark.usefixtures("few_draws")
def test_a_true_saving_is_found() -> None:
    """30% with 60 families, and 15% with 125: what the tables promise."""
    for target, families in ((0.70, 60), (0.85, 125)):
        truth, world = saving_of(0.95, target)
        found = verdict_rates(truth, world, (1,) * families, 5, 40, "test")
        assert found["better"] >= 0.7


@pytest.mark.usefixtures("few_draws")
def test_whole_verdicts_are_right_on_125_families() -> None:
    """The whole way from rows to a verdict: the same arm does not win, and a loss of ten points
    does not either, however cheap it is."""
    shape, world = (1,) * 125, World(limit=4.0)
    assert verdict_rates(*saving_of(0.95, 1.0), shape, 3, 40, "test")["better"] <= 0.1
    lost = verdict_rates(Truth(broken=MARGIN / 0.95, ratio=0.6), world, shape, 3, 40, "test")
    assert lost["better"] <= 0.1
    assert lost["worse"] > 0.5


@pytest.mark.usefixtures("few_draws")
@pytest.mark.parametrize("name", ["usual", "loud", "many families never solved"])
def test_the_noise_band_covers_a_third_run_of_the_same_arm(name: str) -> None:
    """Also where whole families are never solved: they are lost in every run of the arm alike, so
    an ordinary bound without an unseen family is enough for a band."""
    found = band_misses(BANDS[name](0.8), (1,) * 45, 3, 100, "test")
    assert max(found.values()) <= 0.12


@pytest.mark.usefixtures("few_draws")
def test_a_band_without_a_width_makes_no_false_win() -> None:
    """When families are only always or never solved, two runs are often equal and the band is
    zero. The claim has its own bound with an unseen family, and that one holds."""
    world, shape = BANDS["families always or never solved"](0.8), (1,) * 45
    rng, plan = random.Random(5), plan_for(shape, primary=Metric.SUCCESS)
    widths, wins = [], 0
    for _ in range(60):
        rows = rows_of(rng, shape, {"ours": SAME, "ours again": SAME, "lean": SAME}, world)
        found = evaluate(rows, plan)
        widths.append(found.noise.success)
        wins += found.of("lean").verdict == "better"
    assert widths.count(0.0) > 5
    assert wins == 0
