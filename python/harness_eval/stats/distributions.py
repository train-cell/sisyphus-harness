"""The few distributions that the bounds need, from the standard library only.

The regularized incomplete beta function is computed by its continued fraction (NIST Digital
Library of Mathematical Functions, 8.17.22) with the method of Lentz. The tests compare every
function with published tables.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from functools import lru_cache
from statistics import NormalDist

_TINY = 1e-300
_CLOSE = 1e-15
_MAX_STEPS = 10_000
_HALVINGS = 200


def _incomplete_beta(a: float, b: float, x: float) -> float:
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    # The fraction converges fast only on this side; the other side follows by symmetry.
    if x > (a + 1) / (a + b + 2):
        return 1.0 - _incomplete_beta(b, a, 1 - x)
    front = math.exp(
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
        - math.log(a)
    )
    return front * _beta_fraction(a, b, x)


def _beta_fraction(a: float, b: float, x: float) -> float:
    upper, lower = 1.0, 1 / _not_zero(1 - (a + b) * x / (a + 1))
    result = lower
    for step in range(1, _MAX_STEPS):
        for term in (
            step * (b - step) * x / ((a + 2 * step - 1) * (a + 2 * step)),
            -(a + step) * (a + b + step) * x / ((a + 2 * step) * (a + 2 * step + 1)),
        ):
            lower = 1 / _not_zero(1 + term * lower)
            upper = _not_zero(1 + term / upper)
            result *= lower * upper
        if abs(lower * upper - 1) < _CLOSE:
            return result
    raise ArithmeticError(f"the beta fraction did not settle for {a}, {b}, {x}")


def _not_zero(value: float) -> float:
    return value if abs(value) > _TINY else _TINY


def student_t_tail(value: float, freedom: float) -> float:
    """The chance that a Student t value is larger than `value`."""
    if not freedom > 0:
        raise ValueError("Student t needs at least a part of one degree of freedom")
    if math.isinf(value):
        return 0.0 if value > 0 else 1.0
    tail = _incomplete_beta(freedom / 2, 0.5, freedom / (freedom + value * value)) / 2
    return tail if value > 0 else 1 - tail


@lru_cache(maxsize=4096)
def student_t_quantile(share: float, freedom: float) -> float:
    """The value that a Student t value stays below with the chance `share`."""
    _check_share(share)
    if share < 0.5:
        return -student_t_quantile(1 - share, freedom)
    low, high = 0.0, 1.0
    while student_t_tail(high, freedom) > 1 - share:
        high *= 2
    return _halve(low, high, lambda value: student_t_tail(value, freedom) > 1 - share)


def normal_quantile(share: float) -> float:
    _check_share(share)
    return NormalDist().inv_cdf(share)


def _halve(low: float, high: float, is_too_low: Callable[[float], bool]) -> float:
    for _ in range(_HALVINGS):
        middle = (low + high) / 2
        if is_too_low(middle):
            low = middle
        else:
            high = middle
    return (low + high) / 2


def _check_share(share: float) -> None:
    if not 0 < share < 1:
        raise ValueError("a share between 0 and 1 is needed")
