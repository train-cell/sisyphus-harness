"""Cost, tokens and time of two arms (plan §1.2, §11.3, §11.4, D17).

What "cheaper" is about, in one sentence: the total that an arm spends per verified success on the
same tasks, where every attempt counts and is measured in the typical value of its task, every task
family counts once, and no attempt costs more than the declared limit.

- The typical value comes from an earlier run of the baseline. It makes a small task and a large one
  count alike, and it was fixed before the run, so no arm can move it.
- The limit makes the claim provable at all: a family that nobody saw can then cost only so much. In
  the bounds of a claim an attempt above the limit counts as the limit, whichever arm it is of, so a
  bound speaks of attempts that are stopped there. The claim holds where the limit holds, so whoever
  uses the winner must stop an attempt there too. The estimate and the totals are the numbers as
  they are: a saving that is there only because of the limit is none.
- An attempt that a kill has cut off has no number. When it was made again, the numbers of the next
  one count, and the repetition is still not solved for a claim that it could help (`pairs.py`).
  When it was not, the number is missing, and unknown is not zero.
- Success is inside the ratio: fewer solved tasks raise it, however cheap an attempt is.
- The typical values are declared, so they can be wrong or chosen: a task that is called ten times
  as large as it is hardly counts, and its limit is far away. So the same total is computed once
  more in units that nobody declared, the median attempt of the second run of the baseline in this
  very run. A saving has to be there too.

The geometric mean of the ratios per task describes a usual task. It hides a rare expensive one, so
it decides nothing.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from statistics import median

from harness_eval.stats.bounds import Bounds, Family, Side, mean, saving
from harness_eval.stats.pairs import Pair, Work, by_family, places, value_of
from harness_eval.stats.plan import ComparisonPlan, Metric
from harness_eval.stats.result import Place, Problem
from harness_eval.stats.rows import AttemptRow


@dataclass(frozen=True)
class RatioEvidence:
    """`problem` says why there is no ratio per solved task. `above_limit` names the attempts that
    used more than the limit. `today` is the ratio per solved task in units of today's second run of
    the baseline."""

    geometric: float | None
    per_solved: Bounds | None
    totals: float | None
    problem: Problem | None = None
    above_limit: Problem | None = None
    today: float | None = None


def ratio_of(
    plan: ComparisonPlan,
    pairs: Sequence[Pair],
    metric: Metric,
    again: Mapping[str, Sequence[AttemptRow]],
    *,
    same_arm: bool,
) -> RatioEvidence:
    """`again` has the attempts of the second run of the baseline. `same_arm` is for the noise band:
    the numbers as they are, and the ordinary bounds."""
    works = [work for pair in pairs for work in (pair.baseline, pair.candidate)]
    unknown = places(row for work in works for row in work.without(metric))
    if unknown:
        text = f"{metric} is unknown in {len(unknown)} attempts, and unknown is not zero"
        return RatioEvidence(None, None, None, Problem("ERR_STATS_UNKNOWN_VALUE", text, unknown))
    totals = _totals(pairs, metric)
    zero = tuple(
        sorted(
            Place(work.rows[0].arm, pair.task)
            for pair in pairs
            for work in (pair.baseline, pair.candidate)
            if work.total(metric) == 0
        )
    )
    if zero:
        text = f"{metric} is zero for a whole task, and a zero has no ratio"
        return RatioEvidence(None, None, totals, Problem("ERR_STATS_ZERO_VALUE", text, zero))
    geometric = _geometric(pairs, metric)
    if totals is None:
        text = "an arm has no verified success, so there is no value per solved task"
        return RatioEvidence(geometric, None, None, Problem("ERR_STATS_NO_SUCCESS", text))
    if metric not in plan.typical:
        text = f"the plan declares no typical values for {metric}, so nothing is claimed about it"
        return RatioEvidence(geometric, None, totals, Problem("ERR_STATS_NO_TYPICAL", text))
    units = _Units(metric, plan, pairs)
    if same_arm:
        return RatioEvidence(geometric, units.ordinary(), totals)
    today = _today(pairs, metric, again)
    return RatioEvidence(geometric, units.bounds(), totals, above_limit=units.above(), today=today)


@dataclass(frozen=True)
class _Units:
    """One metric of all pairs, in units of the typical value of each task."""

    metric: Metric
    plan: ComparisonPlan
    pairs: Sequence[Pair]

    def bounds(self) -> Bounds:
        """Each side with the data that speaks least for its claim."""
        return Bounds(
            self._estimate(),
            low=self._side(lambda pair: (pair.baseline, pair.candidate)),
            high=self._side(lambda pair: (pair.candidate, pair.baseline)),
        )

    def ordinary(self) -> Bounds:
        """For the noise band, which is compared with the estimate. So both are the numbers as they
        are: a loop of the baseline is a difference between its two runs, however large it is."""
        plain = by_family(self.pairs, self._plain)
        turned: list[Family] = [(c, d, a, b) for a, b, c, d in plain]
        return Bounds(self._estimate(), Side(turned, saving, None), Side(plain, saving, None))

    def above(self) -> Problem | None:
        above = places(row for pair in self.pairs for row in self._above(pair))
        if not above:
            return None
        tasks = list(dict.fromkeys(place.task for place in above))
        text = (
            f"{len(above)} attempts used more than {self.plan.limit:g} times the typical "
            f"{self.metric}, and in the bounds each of them counts as the limit: "
            f"{', '.join(tasks[:3])}{', …' if len(tasks) > 3 else ''}"
        )
        return Problem("attempts-above-limit", text, above)

    def _typical(self, task: str) -> float:
        return self.plan.typical[self.metric].values[task]

    def _estimate(self) -> float:
        return -saving(mean(by_family(self.pairs, self._plain)))

    def _plain(self, pair: Pair) -> Family:
        return _as_they_are(pair, self.metric, self._typical(pair.task))

    def _side(self, arms: Callable[[Pair], tuple[Work, Work]]) -> Side:
        """The claim that the first arm is cheaper than the second. An unseen family may take the
        limit in every attempt of the first arm and solve nothing, where the second solves all for
        nothing."""

        def numbers(pair: Pair) -> Family:
            first, second = arms(pair)
            typical, limit = self._typical(pair.task), self.plan.limit
            return (
                first.spent(self.metric, typical, limit),
                first.solved_at_worst,
                second.spent_at_least(self.metric, typical, limit),
                second.solved_at_best,
            )

        families = by_family(self.pairs, numbers)
        most = max(self.plan.limit, *(family[0] for family in families))
        return Side(families, saving, (most, 0.0, 0.0, 1.0))

    def _above(self, pair: Pair) -> list[AttemptRow]:
        top = self.plan.limit * self._typical(pair.task)
        return [row for row in pair.rows if (value_of(row, self.metric) or 0) > top]


def _as_they_are(pair: Pair, metric: Metric, unit: float) -> Family:
    ours, theirs = pair.candidate, pair.baseline
    return ours.spent(metric, unit), ours.solved, theirs.spent(metric, unit), theirs.solved


def _today(
    pairs: Sequence[Pair], metric: Metric, again: Mapping[str, Sequence[AttemptRow]]
) -> float | None:
    """Both arms are divided by the same number, and it comes from neither of them. None when the
    second run of the baseline has no number for some task."""
    units = {}
    for pair in pairs:
        values = [value_of(row, metric) for row in again.get(pair.task, ()) if not row.incident]
        known = [value for value in values if value is not None]
        if not known or len(known) < len(values) or median(known) == 0:
            return None
        units[pair.task] = median(known)
    families = by_family(pairs, lambda pair: _as_they_are(pair, metric, units[pair.task]))
    return math.exp(-saving(mean(families)))


def _totals(pairs: Sequence[Pair], metric: Metric) -> float | None:
    """The plain total per verified success of the candidate by that of the baseline."""

    def per_solved(works: Sequence[Work]) -> float | None:
        solved = sum(row.solved for work in works for row in work.rows)
        return math.fsum(work.total(metric) for work in works) / solved if solved else None

    ours = per_solved([pair.candidate for pair in pairs])
    theirs = per_solved([pair.baseline for pair in pairs])
    return ours / theirs if ours is not None and theirs else None


def _geometric(pairs: Sequence[Pair], metric: Metric) -> float:
    """The geometric mean of the ratios for the same task, per attempt."""

    def logarithm(pair: Pair) -> Family:
        return (math.log(pair.candidate.total(metric)) - math.log(pair.baseline.total(metric)),)

    return math.exp(mean(by_family(pairs, logarithm))[0])
