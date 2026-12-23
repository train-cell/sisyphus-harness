"""Exact reference values for the tests, computed another way than the code under test."""

from __future__ import annotations

import math


def share_limit(seen: int, trials: int, alpha: float = 0.05) -> float:
    """The exact one-sided upper limit of Clopper and Pearson for a share, after `seen` of
    `trials`."""
    if not 0 <= seen <= trials or trials < 1:
        raise ValueError("seen is between 0 and the number of trials")
    if seen == trials:
        return 1.0
    low, high = 0.0, 1.0
    for _ in range(100):
        middle = (low + high) / 2
        if _at_most(seen, trials, middle) > alpha:
            low = middle
        else:
            high = middle
    return low


def _at_most(seen: int, trials: int, share: float) -> float:
    return math.fsum(
        math.comb(trials, k) * share**k * (1 - share) ** (trials - k) for k in range(seen + 1)
    )


def unseen_share(families: int, alpha: float = 0.05) -> float:
    """How common something can still be when none of `families` showed it."""
    return float(1 - alpha ** (1 / families))
