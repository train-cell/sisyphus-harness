"""The bounds against exact values (plan §11.4). Their error rates are in `test_error_rates.py`."""

import math
import random
from statistics import fmean, stdev

import pytest
from harness_eval.stats.bounds import (
    MIN_FAMILIES,
    Bounds,
    Family,
    Side,
    difference,
    saving,
)
from harness_eval.stats.distributions import student_t_quantile
from tests.harness_eval.stats.reference import share_limit, unseen_share

LOST: Family = (-1.0,)


def bounds_of(values: list[float], unseen: Family | None = LOST) -> Bounds:
    """A difference of success with the same data on both sides."""
    return Bounds(
        fmean(values),
        Side([(value,) for value in values], difference, unseen),
        Side([(-value,) for value in values], difference, unseen),
    )


def noisy(families: int, seed: int = 1, spread: float = 0.3) -> list[float]:
    rng = random.Random(seed)
    return [max(-1.0, min(1.0, rng.gauss(0.05, spread))) for _ in range(families)]


@pytest.mark.parametrize("families", [5, 10, 14, 36, 125])
def test_equal_outcomes_have_a_width(families: int) -> None:
    """Nothing seen in all families: the bound is the exact limit for what nobody saw, and never
    narrower. The draws leave a difference of a few steps."""
    bounds = bounds_of([0.0] * families)
    assert bounds.estimate == 0.0
    exact = unseen_share(families)
    assert -exact * 1.005 < bounds.lower() <= -exact + 1e-12
    assert bounds.upper() == -bounds.lower()


def test_ten_points_can_be_excluded_from_29_families_on() -> None:
    assert bounds_of([0.0] * 29).lower() > -0.10
    assert bounds_of([0.0] * 28).lower() < -0.10


@pytest.mark.parametrize(("lost", "families"), [(1, 10), (3, 10), (2, 36), (9, 36), (6, 125)])
def test_losses_of_whole_families_have_the_exact_limit_of_a_share(lost: int, families: int) -> None:
    """That of Clopper and Pearson. The error of the draws makes it wider, never narrower."""
    values = [-1.0] * lost + [0.0] * (families - lost)
    exact = share_limit(lost, families)
    assert exact <= -bounds_of(values).lower() < 1.04 * exact


def test_the_wider_of_the_two_bounds_counts() -> None:
    """One family far on the good side: the jackknife is wider, and it is the t interval of the
    textbook. Quiet families: the unseen family makes the bound wider."""
    values = [10.0, *[0.01 * index for index in range(35)]]
    textbook = fmean(values) - student_t_quantile(0.95, 35) * stdev(values) / 6
    assert bounds_of(values).lower() == pytest.approx(textbook, abs=1e-9)
    quiet = [0.01 * index for index in range(36)]
    textbook = fmean(quiet) - student_t_quantile(0.95, 35) * stdev(quiet) / 6
    assert bounds_of(quiet).lower() < textbook - 0.05


def test_the_ordinary_bound_has_no_unseen_family() -> None:
    """The bound for a noise band: the t interval on both sides, and no width without noise."""
    quiet = [0.01 * index for index in range(36)]
    reach = student_t_quantile(0.95, 35) * stdev(quiet) / 6
    bounds = bounds_of(quiet, unseen=None)
    assert bounds.lower() == pytest.approx(fmean(quiet) - reach, abs=1e-9)
    assert bounds.upper() == pytest.approx(fmean(quiet) + reach, abs=1e-9)
    assert bounds.p_above(bounds.lower()) == pytest.approx(0.05, abs=1e-9)
    still = bounds_of([0.0] * 36, unseen=None)
    assert (still.lower(), still.upper()) == (0.0, 0.0)


def test_exchanged_arms_give_the_mirrored_bounds_to_the_last_bit() -> None:
    rng = random.Random(4)
    ours = [(rng.uniform(0.5, 2), rng.uniform(0.3, 1)) for _ in range(14)]
    theirs = [(rng.uniform(0.5, 2), rng.uniform(0.3, 1)) for _ in range(14)]
    worst = (4.0, 0.0, 0.0, 1.0)
    there = Side([(*a, *b) for a, b in zip(ours, theirs, strict=True)], saving, worst)
    back = Side([(*b, *a) for a, b in zip(ours, theirs, strict=True)], saving, worst)
    assert there.estimate == -back.estimate
    one, two = (
        Bounds(-first.estimate, low=second, high=first)
        for first, second in ((there, back), (back, there))
    )
    assert (one.lower(), one.upper()) == (-two.upper(), -two.lower())
    assert one.p_above(0.1) == two.p_below(-0.1)


def test_the_order_of_the_families_does_not_matter() -> None:
    values = noisy(36)
    shuffled = values[:]
    random.Random(9).shuffle(shuffled)
    one, two = (
        Side([(v,) for v in values], difference, LOST),
        Side([(v,) for v in shuffled], difference, LOST),
    )
    assert (one.estimate, one.bound(0.05)) == (two.estimate, two.bound(0.05))


@pytest.mark.parametrize("level", [0.05, 0.025, 0.05 / 7])
def test_the_chance_and_the_bound_never_disagree(level: float) -> None:
    for unseen in (LOST, None):
        bounds = bounds_of(noisy(14), unseen)
        around = [bounds.lower(level) + step for step in (-0.01, -1e-6, 1e-6, 0.01, 0.2)]
        for threshold in [*around, -0.3, 0.0, 0.1]:
            assert (bounds.p_above(threshold) <= level) == (bounds.lower(level) > threshold)
            assert (bounds.p_below(-threshold) <= level) == (bounds.upper(level) < -threshold)


def test_a_stricter_level_gives_a_wider_bound() -> None:
    bounds = bounds_of(noisy(36))
    lower = [bounds.lower(level) for level in (0.05, 0.025, 0.01, 0.001)]
    assert lower == sorted(lower, reverse=True)
    assert len(set(lower)) == 4
    assert bounds.lower(1e-9) == -math.inf


def test_a_saving_is_the_ratio_of_two_totals_per_success() -> None:
    """Spent 3 for 0.5 solved against 2 for 0.8: 6 against 2.5, so 2.4 times as much."""
    assert saving((3.0, 0.5, 2.0, 0.8)) == pytest.approx(-math.log(2.4))
    assert saving((1.0, 0.0, 1.0, 1.0)) == -math.inf
    assert saving((1.0, 1.0, 0.0, 1.0)) == -math.inf
    assert saving((0.0, 1.0, 1.0, 1.0)) == math.inf
    assert saving((1.0, 1.0, 1.0, 0.0)) == math.inf


def test_a_saving_without_noise_needs_enough_families_for_the_limit() -> None:
    """An unseen family with weight w spends the limit and solves nothing, where the baseline
    solves it for nothing. By hand, a saving of 15% survives while 0.85 (1 - w) + limit w stays
    below (1 - w)**2, and w is 1 - 0.05**(1/n)."""

    def is_cheaper(families: int, limit: float, factor: float = 0.85) -> bool:
        side = Side([(factor, 1.0, 1.0, 1.0)] * families, saving, (limit, 0.0, 0.0, 1.0))
        return side.p_above(0.0) <= 0.05

    def needed(limit: float) -> int:
        share = next(
            w / 1e6 for w in range(1, 10**6)
            if 0.85 * (1 - w / 1e6) + limit * w / 1e6 >= (1 - w / 1e6) ** 2
        )  # fmt: skip
        return math.ceil(math.log(0.05) / math.log(1 - share))

    assert (needed(4.0), needed(2.0)) == (101, 61)
    for limit in (4.0, 2.0):
        assert is_cheaper(needed(limit) + 1, limit)
        assert not is_cheaper(needed(limit) - 1, limit)


def test_a_success_that_hangs_on_one_family_has_no_bound() -> None:
    families = [(1.0, 1.0 if index == 0 else 0.0, 1.0, 1.0) for index in range(14)]
    for unseen in ((4.0, 0.0, 0.0, 1.0), None):
        side = Side(families, saving, unseen)
        assert math.isfinite(side.estimate)
        assert side.bound(0.05) == -math.inf
        assert side.p_above(-50.0) == 1.0


def test_too_few_families_have_no_bound() -> None:
    few = bounds_of([1.0] * (MIN_FAMILIES - 1))
    assert (few.lower(), few.upper(), few.p_above(-1.0)) == (-math.inf, math.inf, 1.0)
    assert few.estimate == 1.0
    assert bounds_of([1.0] * MIN_FAMILIES).lower() > 0
    assert Bounds(1.0, None, None).p_above(-1.0) == 1.0
