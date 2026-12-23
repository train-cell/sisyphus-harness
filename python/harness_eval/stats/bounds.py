"""One-sided bounds for a paired effect, clustered by task family (plan §11.4).

An effect is the mean over the tasks. Families are independent, the tasks of one family are not.
Two bounds are computed, and the one further away from the estimate counts:

1. *Unseen family.* A cluster bootstrap with smooth weights (the gaps between sorted uniform
   numbers). One more family takes part that nobody saw: as large as the largest one and as bad as
   the effect can be. For losses of whole tasks this is exactly the limit of Clopper and Pearson.
   It keeps a width when every outcome is the same.
2. *Family jackknife* with Student t and one degree of freedom less than there are families. It is
   the wider one when the noise is loud and the families are few.

Why both: the numbers below are the rates of false claims at a promised 5%, from
`python/tests/harness_eval/stats/error_rates.py`; the trace of M0.6 has the full table.

MEASURED

The seed is fixed, so the same families always give the same bounds.
"""

from __future__ import annotations

import math
import random
from bisect import bisect_right
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache
from itertools import pairwise

from harness_eval.stats.distributions import student_t_quantile, student_t_tail
from harness_eval.stats.plan import ALPHA

METHOD = "unseen-family bootstrap and family jackknife, the wider bound"
SEED = 20_261_223
DRAWS = 9_999
MIN_FAMILIES = 5
# A family that nobody saw may cost this many times as much with one arm as with the other.
UNSEEN_RATIO = 4.0
# The weights of up to this many families are kept in memory; about 32 bytes for each number.
_KEPT_FAMILIES = 400


@dataclass(frozen=True, order=True)
class FamilySum:
    """The sums over the tasks of one family: the effect of each task, and its share of solved
    attempts for both arms. Equal shares mean that success plays no part in the effect."""

    tasks: int
    total: float
    candidate: float
    baseline: float

    def mirrored(self) -> FamilySum:
        """The same family with the arms exchanged."""
        return FamilySum(self.tasks, -self.total, self.baseline, self.candidate)


class _Side:
    """The lower bound of the effect. The upper bound is the lower bound of the mirrored data."""

    def __init__(self, families: Iterable[FamilySum], floor: float) -> None:
        self._families = sorted(families)
        self._floor = floor
        self.estimate = _effect(self._families)
        self._freedom = len(self._families) - 1
        self._is_open = len(self._families) < MIN_FAMILIES or not math.isfinite(self.estimate)
        self._spread = math.inf if self._is_open else _jackknife(self._families)
        self._draws = [] if self._is_open else sorted(self._unseen_draws())

    def bound(self, level: float) -> float:
        place = int(level * (DRAWS + 1) + 1e-9)
        if self._is_open or place < 1 or math.isinf(self._spread):
            return -math.inf
        by_jackknife = self.estimate - student_t_quantile(1 - level, self._freedom) * self._spread
        return min(by_jackknife, self._draws[place - 1])

    def p_above(self, threshold: float) -> float:
        """The chance to see this much when the effect is not above the threshold."""
        if self._is_open or math.isinf(self._spread):
            return 1.0
        by_draws = (1 + bisect_right(self._draws, threshold)) / (DRAWS + 1)
        distance = self.estimate - threshold
        if self._spread == 0:
            by_jackknife = 0.0 if distance > 0 else 1.0
        else:
            by_jackknife = student_t_tail(distance / self._spread, self._freedom)
        return max(by_draws, by_jackknife)

    def _unseen_draws(self) -> Iterator[float]:
        families = self._families
        count = math.fsum(item.tasks for item in families)
        largest = max(item.tasks for item in families)
        worst = min(self._floor, *(item.total / item.tasks for item in families))
        # Its success is the average one. That it may fail is what the bound of success is for.
        unseen = FamilySum(
            largest,
            largest * worst,
            largest * math.fsum(item.candidate for item in families) / count,
            largest * math.fsum(item.baseline for item in families) / count,
        )
        everybody = [*families, unseen]
        tasks = [float(item.tasks) for item in everybody]
        totals = [item.total for item in everybody]
        candidate = [item.candidate for item in everybody]
        baseline = [item.baseline for item in everybody]
        has_factor = candidate != baseline
        for weights in _weights(len(families)):
            mean = math.sumprod(weights, totals) / math.sumprod(weights, tasks)
            if has_factor:
                mean -= _log_ratio(
                    math.sumprod(weights, candidate), math.sumprod(weights, baseline)
                )
            yield mean


@dataclass(frozen=True)
class Bounds:
    """An effect with its bounds on both sides. `low` answers for claims that the effect is above
    something, `high` for claims that it is below. They differ in their data only when an incident
    on our side must count against the claim. A side without data has no bound."""

    estimate: float
    low: _Side | None
    high: _Side | None

    @classmethod
    def of(
        cls,
        families: Sequence[FamilySum],
        floor: float,
        *,
        low: Sequence[FamilySum] | None = None,
        high: Sequence[FamilySum] | None = None,
    ) -> Bounds:
        """`low` and `high` replace the families where one side needs data of its own; an empty
        list means that this side has none."""
        low = families if low is None else low
        high = families if high is None else high
        return cls(
            _effect(sorted(families)),
            _Side(low, floor) if low else None,
            _Side([item.mirrored() for item in high], floor) if high else None,
        )

    def lower(self, level: float = ALPHA) -> float:
        return -math.inf if self.low is None else self.low.bound(level)

    def upper(self, level: float = ALPHA) -> float:
        return math.inf if self.high is None else -self.high.bound(level)

    def p_above(self, threshold: float) -> float:
        return 1.0 if self.low is None else self.low.p_above(threshold)

    def p_below(self, threshold: float) -> float:
        return 1.0 if self.high is None else self.high.p_above(-threshold)


def _effect(families: Sequence[FamilySum]) -> float:
    """The mean over the tasks, less the logarithm of the ratio of the two shares of solved
    attempts. Without any success of an arm it is not a number."""
    tasks = math.fsum(item.tasks for item in families)
    mean = math.fsum(item.total for item in families) / tasks
    return mean - _log_ratio(
        math.fsum(item.candidate for item in families),
        math.fsum(item.baseline for item in families),
    )


def _log_ratio(candidate: float, baseline: float) -> float:
    if candidate <= 0 or baseline <= 0:
        return math.nan
    return math.log(candidate) - math.log(baseline)


def _jackknife(families: Sequence[FamilySum]) -> float:
    """The standard error from leaving out one family at a time. When one family holds every
    success of an arm, there is none."""
    if min(sum(f.candidate > 0 for f in families), sum(f.baseline > 0 for f in families)) < 2:
        return math.inf
    tasks = math.fsum(item.tasks for item in families)
    total = math.fsum(item.total for item in families)
    candidate = math.fsum(item.candidate for item in families)
    baseline = math.fsum(item.baseline for item in families)
    without = [
        (total - item.total) / (tasks - item.tasks)
        - _log_ratio(candidate - item.candidate, baseline - item.baseline)
        for item in families
    ]
    count = len(families)
    middle = math.fsum(without) / count
    squares = math.fsum((value - middle) ** 2 for value in without)
    return math.sqrt((count - 1) / count * squares)


def _weights(families: int) -> Iterable[Sequence[float]]:
    return _kept(families) if families <= _KEPT_FAMILIES else _drawn(families)


@lru_cache(maxsize=8)
def _kept(families: int) -> tuple[tuple[float, ...], ...]:
    return tuple(_drawn(families))


def _drawn(families: int) -> Iterator[tuple[float, ...]]:
    """For each draw one weight per family and one for the unseen family; together they are 1."""
    source = random.Random(f"{SEED}:{families}")
    for _ in range(DRAWS):
        cuts = sorted(source.random() for _ in range(families))
        yield tuple(right - left for left, right in pairwise((0.0, *cuts, 1.0)))
