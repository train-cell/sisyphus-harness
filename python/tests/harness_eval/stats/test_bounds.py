"""The bounds against exact values (plan §11.4). Their error rates are in `test_error_rates.py`."""

import math
import random
from statistics import fmean, stdev

import pytest
from harness_eval.stats.bounds import DRAWS, MIN_FAMILIES, UNSEEN_RATIO, Bounds, FamilySum
from harness_eval.stats.distributions import student_t_quantile
from tests.harness_eval.stats.reference import share_limit, unseen_share

FLOOR = -1.0


def family(total: float, tasks: int = 1) -> FamilySum:
    """Without a factor for success: both sides have the same sum there."""
    return FamilySum(tasks, total, float(tasks), float(tasks))


def noisy(families: int, seed: int = 1, spread: float = 0.3) -> list[FamilySum]:
    rng = random.Random(seed)
    return [family(rng.gauss(0.05, spread) * size, size) for size in (1, 2, 3) * families][
        :families
    ]


@pytest.mark.parametrize("families", [5, 10, 14, 36, 125])
def test_equal_outcomes_have_a_width(families: int) -> None:
    """Nothing seen in all families: the bound is the exact limit for what nobody saw. It comes
    from draws, so it may differ by four standard errors of a quantile."""
    bounds = Bounds.of([family(0.0)] * families, FLOOR)
    assert bounds.estimate == 0.0
    exact = unseen_share(families)
    density = families * (1 - exact) ** (families - 1)
    allowed = 4 * math.sqrt(0.05 * 0.95 / DRAWS) / density
    assert bounds.lower() == pytest.approx(-exact, abs=allowed)
    assert bounds.upper() == -bounds.lower()


@pytest.mark.parametrize(("lost", "families"), [(1, 10), (3, 10), (2, 36), (9, 36), (6, 125)])
def test_losses_of_whole_tasks_have_the_exact_limit_of_a_share(lost: int, families: int) -> None:
    sums = [family(-1.0)] * lost + [family(0.0)] * (families - lost)
    assert Bounds.of(sums, FLOOR).lower() == pytest.approx(-share_limit(lost, families), abs=0.008)


def test_the_wider_of_the_two_bounds_counts() -> None:
    """One family far on the good side: the jackknife is wider, and for families of one size it is
    the t interval of the textbook. Quiet families: the unseen family makes the bound wider."""
    values = [10.0, *[0.01 * index for index in range(35)]]
    loud = Bounds.of([family(value) for value in values], FLOOR)
    spread = stdev(values) / math.sqrt(len(values))
    textbook = fmean(values) - student_t_quantile(0.95, 35) * spread
    assert loud.lower() == pytest.approx(textbook, abs=1e-9)
    quiet = [0.01 * index for index in range(36)]
    textbook = fmean(quiet) - student_t_quantile(0.95, 35) * stdev(quiet) / 6
    assert Bounds.of([family(value) for value in quiet], FLOOR).lower() < textbook - 0.05


def test_repeated_siblings_are_no_new_evidence() -> None:
    """Each task copied three times inside its family changes nothing at all."""
    single = noisy(14)
    copied = [FamilySum(s.tasks * 3, s.total * 3, s.candidate * 3, s.baseline * 3) for s in single]
    one, many = Bounds.of(single, FLOOR), Bounds.of(copied, FLOOR)
    assert many.lower() == pytest.approx(one.lower(), abs=1e-12)
    assert many.upper() == pytest.approx(one.upper(), abs=1e-12)
    as_strangers = Bounds.of(single * 3, FLOOR)
    assert as_strangers.lower() > one.lower() + 0.02


def test_exchanged_arms_give_the_mirrored_bounds_to_the_last_bit() -> None:
    sums = [
        FamilySum(size, total, 0.9 * size - index / 50, 0.7 * size)
        for index, (size, total) in enumerate((s.tasks, s.total) for s in noisy(14))
    ]
    there = Bounds.of(sums, FLOOR)
    back = Bounds.of([item.mirrored() for item in sums], FLOOR)
    assert (back.lower(), back.upper()) == (-there.upper(), -there.lower())
    assert back.estimate == -there.estimate
    assert back.p_above(0.0) == there.p_below(0.0)


def test_the_order_of_the_families_does_not_matter() -> None:
    sums = noisy(36)
    shuffled = sums[:]
    random.Random(9).shuffle(shuffled)
    one, two = Bounds.of(sums, FLOOR), Bounds.of(shuffled, FLOOR)
    assert (one.estimate, one.lower(), one.upper()) == (two.estimate, two.lower(), two.upper())


@pytest.mark.parametrize("level", [0.05, 0.025, 0.05 / 7])
def test_the_chance_and_the_bound_never_disagree(level: float) -> None:
    bounds = Bounds.of(noisy(14), FLOOR)
    around = [bounds.lower(level) + step for step in (-0.01, -1e-6, 1e-6, 0.01, 0.2)]
    for threshold in [*around, -0.3, 0.0, 0.1]:
        assert (bounds.p_above(threshold) <= level) == (bounds.lower(level) > threshold)
        assert (bounds.p_below(-threshold) <= level) == (bounds.upper(level) < -threshold)


def test_a_stricter_level_gives_a_wider_bound() -> None:
    bounds = Bounds.of(noisy(36), FLOOR)
    lower = [bounds.lower(level) for level in (0.05, 0.025, 0.01, 0.001)]
    assert lower == sorted(lower, reverse=True)
    assert len(set(lower)) == 4
    assert bounds.lower(1e-9) == -math.inf


def test_the_factor_for_success_moves_the_ratio_and_its_bounds() -> None:
    """Equal cost per attempt, but the candidate solves half as many: twice the cost per task."""
    sums = [FamilySum(1, 0.0, 0.5, 1.0)] * 36
    bounds = Bounds.of(sums, -math.log(UNSEEN_RATIO))
    assert bounds.estimate == pytest.approx(math.log(2))
    assert bounds.lower() < math.log(2) < bounds.upper()


def test_a_success_that_hangs_on_one_family_has_no_bound() -> None:
    sums = [FamilySum(1, 0.0, 1.0 if index == 0 else 0.0, 1.0) for index in range(14)]
    bounds = Bounds.of(sums, -math.log(UNSEEN_RATIO))
    assert (bounds.lower(), bounds.upper()) == (-math.inf, math.inf)
    assert bounds.p_above(-50.0) == bounds.p_below(50.0) == 1.0


def test_too_few_families_have_no_bound() -> None:
    few = Bounds.of([family(1.0)] * (MIN_FAMILIES - 1), FLOOR)
    assert (few.lower(), few.upper(), few.p_above(-1.0)) == (-math.inf, math.inf, 1.0)
    assert few.estimate == 1.0
    assert Bounds.of([family(1.0)] * MIN_FAMILIES, FLOOR).lower() > 0


def test_one_wild_family_widens_the_bound_and_does_not_decide() -> None:
    calm = [family(0.0)] * 35
    wild = Bounds.of([*calm, family(-math.log(1000))], -math.log(UNSEEN_RATIO))
    assert wild.estimate < -0.15
    assert wild.upper() > 0.0


def test_the_unseen_family_is_at_least_as_bad_as_the_worst_seen() -> None:
    """A floor above the data would make the bound too narrow."""
    sums = [family(-2.0), *[family(0.0)] * 35]
    assert Bounds.of(sums, -0.1).lower() == Bounds.of(sums, -2.0).lower()
    assert Bounds.of(sums, -5.0).lower() < Bounds.of(sums, -2.0).lower()
