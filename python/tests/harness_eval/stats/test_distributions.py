"""The distributions against published tables (plan §11.4).

Student t: NIST/SEMATECH e-Handbook of Statistical Methods, 1.3.6.7.2, "Critical Values of the
Student's t Distribution". Normal: 1.3.6.7.1. Shares: the one-sided 95% limits of Clopper and
Pearson for 10 trials, as in NBS Handbook 91 (Natrella), table A-23.
"""

import math

import pytest
from harness_eval.stats.distributions import (
    normal_quantile,
    student_t_quantile,
    student_t_tail,
)
from tests.harness_eval.stats.reference import share_limit, unseen_share

SHARES = (0.90, 0.95, 0.975, 0.99, 0.995)
T_TABLE = {
    1: (3.078, 6.314, 12.706, 31.821, 63.657),
    2: (1.886, 2.920, 4.303, 6.965, 9.925),
    4: (1.533, 2.132, 2.776, 3.747, 4.604),
    5: (1.476, 2.015, 2.571, 3.365, 4.032),
    10: (1.372, 1.812, 2.228, 2.764, 3.169),
    13: (1.350, 1.771, 2.160, 2.650, 3.012),
    30: (1.310, 1.697, 2.042, 2.457, 2.750),
    60: (1.296, 1.671, 2.000, 2.390, 2.660),
    100: (1.290, 1.660, 1.984, 2.364, 2.626),
}


@pytest.mark.parametrize("freedom", sorted(T_TABLE))
def test_student_t_has_the_published_critical_values(freedom: int) -> None:
    for share, printed in zip(SHARES, T_TABLE[freedom], strict=True):
        assert student_t_quantile(share, freedom) == pytest.approx(printed, abs=0.00051)
        assert student_t_tail(printed, freedom) == pytest.approx(1 - share, abs=0.0002)


def test_the_t_distribution_is_symmetric_and_has_no_holes() -> None:
    assert student_t_tail(0.0, 7) == pytest.approx(0.5, abs=1e-14)
    assert student_t_quantile(0.5, 7) == pytest.approx(0.0, abs=1e-12)
    for value in (0.1, 0.9, 1.0, 2.5, 40.0):
        both = student_t_tail(value, 7) + student_t_tail(-value, 7)
        assert both == pytest.approx(1.0, abs=1e-13)
    assert student_t_tail(math.inf, 7) == 0.0
    assert student_t_tail(-math.inf, 7) == 1.0


def test_one_degree_of_freedom_has_the_closed_form_of_cauchy() -> None:
    for value in (-30.0, -1.0, 0.3, 2.0, 500.0):
        closed = 0.5 - math.atan(value) / math.pi
        assert student_t_tail(value, 1) == pytest.approx(closed, rel=1e-10)


def test_the_normal_quantiles_are_the_published_ones() -> None:
    printed = {0.80: 0.842, 0.90: 1.282, 0.95: 1.645, 0.975: 1.960, 0.99: 2.326}
    for share, value in printed.items():
        assert normal_quantile(share) == pytest.approx(value, abs=0.0005)
    assert student_t_quantile(0.95, 100_000) == pytest.approx(1.645, abs=0.0005)


def test_the_limits_of_a_share_are_the_published_ones() -> None:
    for seen, printed in {0: 0.259, 1: 0.394, 2: 0.507, 3: 0.607}.items():
        assert share_limit(seen, 10) == pytest.approx(printed, abs=0.0006)
    assert share_limit(10, 10) == 1.0


def test_what_nobody_saw_in_a_few_families_can_still_be_common() -> None:
    """The exact form of the "rule of three"."""
    for families in (5, 14, 36, 125):
        assert unseen_share(families) == pytest.approx(share_limit(0, families), abs=1e-9)
    assert unseen_share(36) == pytest.approx(0.0798, abs=0.0001)
    assert unseen_share(125) == pytest.approx(0.0237, abs=0.0001)


@pytest.mark.parametrize("share", [0.0, 1.0, -0.1, math.nan])
def test_a_share_outside_the_open_interval_is_refused(share: float) -> None:
    with pytest.raises(ValueError):
        student_t_quantile(share, 5)


def test_no_degree_of_freedom_is_refused() -> None:
    with pytest.raises(ValueError):
        student_t_tail(1.0, 0)
