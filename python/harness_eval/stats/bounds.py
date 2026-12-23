"""One-sided bounds for a paired effect, clustered by task family (plan §11.4, D17).

Families are independent, the tasks of one family are not. Every family counts once: its numbers
are the means over its tasks. An effect is a function of the means over the families. Two bounds are
computed, and the one further away from the estimate counts:

1. *Unseen family.* A cluster bootstrap with smooth weights (the gaps between sorted uniform
   numbers). One more family takes part that nobody saw, with the same weight as every other and as
   bad as a family can be. For numbers between fixed limits this is the bound of Gaffke; for
   losses of whole tasks it is exactly the limit of Clopper and Pearson. It keeps a width when every
   outcome is the same. It needs limits: without them one unseen family could be worse than
   everything that was gained, and no method can exclude that. The draws have an error of their
   own, and three standard errors of it count against the claim.
2. *Family jackknife* with Student t and one degree of freedom less than there are families. This
   is the ordinary bound, and the only one for a noise band.

False claims in % of 1,000 experiments, with the truth exactly on the edge of the claim (families x
repetitions; the largest rate of the worlds in `error_rates.py`):

                                 30x3  30x5  45x3  45x5  60x3  60x5  80x3  80x5 125x3 125x5
    cheaper, 95% solved           0.0   0.0   0.0   0.0   0.1   0.4   0.9   0.5   2.3   1.3
    not worse, 95% solved         1.5   2.0   1.5   2.6   2.3   2.7   3.1   1.8   3.3   3.0
    more solved, 95% solved       0.0   0.0   0.0   0.0   0.2   0.0   0.2   0.2   0.3   0.5
    no limit, 95% solved         55.5  54.5  41.0  42.2  30.7  30.7  21.7  20.4   6.9   9.7
    cheaper, 80% solved           0.0   0.0   0.2   0.2   0.3   0.4   0.9   0.6   1.7   1.4
    not worse, 80% solved         1.6   0.9   2.3   1.4   2.5   2.4   2.9   2.7   2.9   3.4
    more solved, 80% solved       0.3   0.0   1.2   0.0   0.2   0.2   1.8   0.8   1.8   1.3
    no limit, 80% solved         54.0  54.3  41.5  42.5  27.7  31.2  20.2  17.9   6.5   8.9

"No limit" is a world where nobody stops an attempt at the limit, and 2% of the families cost 100
times as much. A sample often shows none of them, and no method can know it. It gets worse: with 1%
of the families at 1,000 times it is 74% with 30 families. So the claim is about work with a limit,
and whoever uses the winner must stop an attempt there too. A remark says so next to every verdict.

Whole verdicts "better" in % of 400 experiments, with equal quality and a true saving:

                                 30x3  30x5  45x3  45x5  60x3  60x5  80x3  80x5 125x3 125x5
    15% cheaper, 95% solved         0     0     0     0     1     0     8     9    74    84
    30% cheaper, 95% solved         0     0    15    14    85    90    99   100   100   100
    15% cheaper, 80% solved         0     0     0     0     1     0     9     8    56    62
    30% cheaper, 80% solved         0     0    14    12    60    69    81    95    96    98

Without any noise the least saving that can be proven is 52% with 30 families, 35% with 45, 26%
with 60, 20% with 80 and 13% with 125. With a limit of 2 it is 31, 21, 16, 12 and 8%.

Two searches of different authors through worlds of two and three kinds of families, summed over
every outcome and not simulated, found nothing worse than 4.94% and 4.92%.

The seed is fixed, so the same families always give the same bounds.
"""

from __future__ import annotations

import math
import random
from bisect import bisect_right
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import cached_property, lru_cache
from itertools import pairwise

from harness_eval.stats.distributions import student_t_quantile, student_t_tail
from harness_eval.stats.plan import ALPHA

METHOD = "unseen-family bootstrap and family jackknife, the wider bound"
SEED = 20_261_223
DRAWS = 9_999
MIN_FAMILIES = 5
# How many standard errors of the simulation count against a claim.
_CAUTION = 3
# The weights of up to this many families are kept in memory; about 32 bytes for each number.
_KEPT_FAMILIES = 400

# The numbers of one family, each the mean over its tasks.
Family = tuple[float, ...]
# From the mean of each number over the families to the gain that a claim is about.
Gain = Callable[[Sequence[float]], float]


def difference(means: Sequence[float]) -> float:
    """The gain of a claim about success: the difference of the two shares."""
    return means[0]


def saving(means: Sequence[float]) -> float:
    """The gain of a claim about cost: the logarithm of how many times as much the other arm spends
    per solved task. The means are what this arm spent and solved, and what the other arm did."""
    spent, solved, other_spent, other_solved = means
    if solved <= 0 or other_spent <= 0:
        return -math.inf
    if spent <= 0 or other_solved <= 0:
        return math.inf
    return (math.log(other_spent) - math.log(spent)) + (math.log(solved) - math.log(other_solved))


class Side:
    """The lower bound of a gain. `unseen` is the worst family that can exist, or None for the
    ordinary bound without one."""

    def __init__(self, families: Iterable[Family], gain: Gain, unseen: Family | None) -> None:
        self.families = tuple(sorted(families))
        self.estimate = gain(mean(self.families))
        self._gain = gain
        self._unseen = unseen
        self._freedom = len(self.families) - 1

    @cached_property
    def _spread(self) -> float:
        """The standard error, or infinity when there is no sound bound."""
        if len(self.families) < MIN_FAMILIES or not math.isfinite(self.estimate):
            return math.inf
        return _jackknife(self.families, self._gain)

    @cached_property
    def _draws(self) -> tuple[list[float], list[float]]:
        """The gain of each draw, sorted, and the chance that belongs to a threshold there.

        Neighbours have almost the same weight for the unseen family. Where one of two neighbours
        is at or below the threshold and the other is not, only the random part decided. The number
        of such pairs is the variance of the count.
        """
        if self._unseen is None:
            return [], []
        found = sorted((gain, number // 2) for number, gain in enumerate(self._gains(self._unseen)))
        chances, single = [], set[int]()
        for count, (_, pair) in enumerate(found, 1):
            single ^= {pair}
            chances.append(_chance(count, len(single)))
        return [gain for gain, _ in found], chances

    def bound(self, level: float) -> float:
        if math.isinf(self._spread):
            return -math.inf
        by_jackknife = self.estimate - student_t_quantile(1 - level, self._freedom) * self._spread
        if self._unseen is None:
            return by_jackknife
        gains, chances = self._draws
        place = bisect_right(chances, level)
        if place == 0:
            return -math.inf
        return min(by_jackknife, gains[min(place, len(gains) - 1)])

    def p_above(self, threshold: float) -> float:
        """The chance to see this much when the gain is not above the threshold."""
        if math.isinf(self._spread):
            return 1.0
        distance = self.estimate - threshold
        if self._spread == 0:
            by_jackknife = 0.0 if distance > 0 else 1.0
        else:
            by_jackknife = student_t_tail(distance / self._spread, self._freedom)
        if self._unseen is None:
            return by_jackknife
        gains, chances = self._draws
        place = bisect_right(gains, threshold)
        return max(chances[place - 1] if place else _chance(0, 0), by_jackknife)

    def _gains(self, unseen: Family) -> Iterator[float]:
        columns = [list(column) for column in zip(*self.families, unseen, strict=True)]
        for weights in _weights(len(self.families)):
            yield self._gain([math.sumprod(weights, column) for column in columns])


@dataclass(frozen=True)
class Bounds:
    """An effect with its bounds on both sides. `low` answers for claims that the effect is above
    something, `high` for claims that it is below. Each side has data of its own, because what is
    uncertain counts against the claim that it could help. A side without data has no bound."""

    estimate: float
    low: Side | None
    high: Side | None

    def lower(self, level: float = ALPHA) -> float:
        return -math.inf if self.low is None else self.low.bound(level)

    def upper(self, level: float = ALPHA) -> float:
        return math.inf if self.high is None else -self.high.bound(level)

    def p_above(self, threshold: float) -> float:
        return 1.0 if self.low is None else self.low.p_above(threshold)

    def p_below(self, threshold: float) -> float:
        return 1.0 if self.high is None else self.high.p_above(-threshold)


def _chance(count: int, single: int) -> float:
    """The share of the draws at or below a threshold, with the error of the draws on top. The two
    under the root make it grow with every further draw."""
    return min(1.0, (1 + count + _CAUTION * math.sqrt(single + 2)) / (DRAWS + 1))


def mean(rows: Sequence[Family]) -> Family:
    """The mean of each number."""
    return tuple(math.fsum(column) / len(rows) for column in zip(*rows, strict=True))


def _jackknife(families: Sequence[Family], gain: Gain) -> float:
    """The standard error from leaving out one family at a time. When the gain hangs on a single
    family, there is none."""
    count = len(families)
    totals = [math.fsum(column) for column in zip(*families, strict=True)]
    without = [
        gain([(total - own) / (count - 1) for total, own in zip(totals, family, strict=True)])
        for family in families
    ]
    if not all(math.isfinite(value) for value in without):
        return math.inf
    middle = math.fsum(without) / count
    squares = math.fsum((value - middle) ** 2 for value in without)
    return math.sqrt((count - 1) / count * squares)


def _weights(families: int) -> Iterable[Sequence[float]]:
    return _kept(families) if families <= _KEPT_FAMILIES else _drawn(families)


@lru_cache(maxsize=8)
def _kept(families: int) -> tuple[tuple[float, ...], ...]:
    return tuple(_drawn(families))


def _drawn(families: int) -> Iterator[tuple[float, ...]]:
    """For each draw one weight per family and one for the unseen family; together they are 1.

    The unseen weight takes every quantile of its distribution once, instead of a random one. So
    the case that matters most, a bad kind of family that nobody saw, has no error of simulation.
    """
    source = random.Random(f"{SEED}:{families}")
    for number in range(1, DRAWS + 1):
        seen = (1 - number / (DRAWS + 1)) ** (1 / families)
        cuts = sorted(source.random() for _ in range(families - 1))
        yield (
            *(seen * (right - left) for left, right in pairwise((0.0, *cuts, 1.0))),
            1 - seen,
        )
