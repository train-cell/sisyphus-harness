"""From the attempts of two arms to effects with bounds (plan §11.3, §11.4, H8).

Every attempt counts. An incident on our side counts as not solved in the estimate. In a bound it
counts against the claim that it could help: for "the candidate is better" the incidents of the
baseline are taken as solved and their cost is not charged to it, and the other way round.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field

from harness_eval.graders.sandbox import NONE
from harness_eval.stats.bounds import UNSEEN_RATIO, Bounds, FamilySum
from harness_eval.stats.plan import MIN_REPETITIONS, Metric
from harness_eval.stats.result import Place, Problem
from harness_eval.stats.rows import AttemptRow, Table

RATIOS = (Metric.COST, Metric.TOKENS, Metric.TIME)
# An unseen family may be lost as a whole.
SUCCESS_FLOOR = -1.0
RATIO_FLOOR = -math.log(UNSEEN_RATIO)


def value_of(row: AttemptRow, metric: Metric) -> float | None:
    match metric:
        case Metric.COST:
            return row.cost_usd
        case Metric.TOKENS:
            return row.tokens
        case Metric.TIME:
            return row.time_ms
        case Metric.SUCCESS:
            return float(row.solved)


@dataclass(frozen=True)
class _Work:
    """What one arm did on one task."""

    rows: tuple[AttemptRow, ...]

    @property
    def share(self) -> float:
        return sum(row.solved for row in self.rows) / len(self.rows)

    @property
    def share_at_best(self) -> float:
        return sum(row.solved or row.incident for row in self.rows) / len(self.rows)

    def spent(self, metric: Metric) -> float:
        return math.fsum(value_of(row, metric) or 0 for row in self.rows)

    def spent_without_incidents(self, metric: Metric) -> float:
        return math.fsum(value_of(row, metric) or 0 for row in self.rows if not row.incident)


@dataclass(frozen=True)
class _Pair:
    task: str
    family: str
    baseline: _Work
    candidate: _Work


@dataclass(frozen=True)
class RatioEvidence:
    per_task: Bounds | None
    per_solved: Bounds | None
    totals: float | None
    problem: Problem | None


@dataclass(frozen=True)
class Evidence:
    """Everything that the verdict on one candidate rests on."""

    candidate: str
    tasks: int
    families: int
    wins: int = 0
    losses: int = 0
    ties: int = 0
    success: Bounds | None = None
    ratios: dict[Metric, RatioEvidence] = field(default_factory=dict)
    protected_lost: tuple[str, ...] = ()
    problems: tuple[Problem, ...] = ()

    def bounds(self, metric: Metric) -> Bounds | None:
        """The effect that decides for a metric: the difference of success, or the logarithm of
        the ratio per solved task."""
        if metric is Metric.SUCCESS:
            return self.success
        found = self.ratios.get(metric)
        return None if found is None else found.per_solved


def compare(table: Table, baseline: str, candidate: str) -> Evidence:
    """Pair the two arms by task. With a missing pair nothing is estimated, because the tasks that
    are left may be the easy ones."""
    problems = _problems(table, (baseline, candidate))
    families = len(set(table.families.values()))
    missing = [p for p in problems if p.code == "ERR_STATS_PAIR_MISSING"]
    if missing:
        return Evidence(candidate, len(table.plan.tasks), families, problems=problems)
    pairs = [
        _Pair(
            task,
            table.families[task],
            _Work(table.of(baseline, task)),
            _Work(table.of(candidate, task)),
        )
        for task in sorted(table.plan.tasks)
    ]
    differences = [pair.candidate.share - pair.baseline.share for pair in pairs]
    return Evidence(
        candidate=candidate,
        tasks=len(pairs),
        families=families,
        wins=sum(difference > 0 for difference in differences),
        losses=sum(difference < 0 for difference in differences),
        ties=sum(difference == 0 for difference in differences),
        success=_success(pairs),
        ratios={metric: _ratio(pairs, metric, baseline, candidate) for metric in RATIOS},
        protected_lost=tuple(
            pair.task
            for pair, difference in zip(pairs, differences, strict=True)
            if pair.task in table.protected and difference < 0
        ),
        problems=problems,
    )


def _problems(table: Table, arms: Sequence[str]) -> tuple[Problem, ...]:
    found = []
    missing = [Place(arm, task, number) for arm in arms for task, number in table.missing(arm)]
    if missing:
        found.append(
            Problem(
                "ERR_STATS_PAIR_MISSING",
                f"{len(missing)} declared attempts are missing, so nothing is estimated",
                tuple(missing),
            )
        )
    if table.plan.repetitions < MIN_REPETITIONS:
        found.append(
            Problem(
                "ERR_STATS_FEW_REPETITIONS",
                f"each task needs {MIN_REPETITIONS} repetitions, not {table.plan.repetitions}",
            )
        )
    rows = [row for arm in arms for row in table.arm(arm)]
    walls = {row.isolation for row in rows if row.isolation is not None}
    if NONE in walls:
        found.append(
            Problem(
                "ERR_STATS_NO_WALL",
                "judged code ran without a wall and could read the right values",
                _places(row for row in rows if row.isolation == NONE),
            )
        )
    if len(walls) > 1:
        found.append(
            Problem(
                "ERR_STATS_WALLS_DIFFER",
                f"the attempts were judged behind different walls: {', '.join(sorted(walls))}",
            )
        )
    return tuple(found)


def _places(rows: Iterable[AttemptRow]) -> tuple[Place, ...]:
    return tuple(sorted({Place(row.arm, row.task, row.repetition) for row in rows}))


def _success(pairs: Sequence[_Pair]) -> Bounds:
    def sums(effect: Callable[[_Pair], float]) -> list[FamilySum]:
        return _by_family((pair.family, effect(pair), 1.0, 1.0) for pair in pairs)

    return Bounds.of(
        sums(lambda pair: pair.candidate.share - pair.baseline.share),
        SUCCESS_FLOOR,
        low=sums(lambda pair: pair.candidate.share - pair.baseline.share_at_best),
        high=sums(lambda pair: pair.candidate.share_at_best - pair.baseline.share),
    )


def _by_family(tasks: Iterable[tuple[str, float, float, float]]) -> list[FamilySum]:
    """(family, effect, solved share of the candidate, of the baseline), summed by family."""
    groups: dict[str, list[tuple[float, float, float]]] = {}
    for family, *values in tasks:
        groups.setdefault(family, []).append((values[0], values[1], values[2]))
    return [
        FamilySum(len(group), *(math.fsum(column) for column in zip(*group, strict=True)))
        for group in groups.values()
    ]


def _ratio(pairs: Sequence[_Pair], metric: Metric, baseline: str, candidate: str) -> RatioEvidence:
    works = [(baseline, pair.task, pair.baseline) for pair in pairs]
    works += [(candidate, pair.task, pair.candidate) for pair in pairs]
    unknown = _places(
        row for _, _, work in works for row in work.rows if value_of(row, metric) is None
    )
    if unknown:
        text = f"{metric} is unknown in {len(unknown)} attempts, and unknown is not zero"
        return RatioEvidence(None, None, None, Problem("ERR_STATS_UNKNOWN_VALUE", text, unknown))
    totals = _totals(pairs, metric)
    zero = tuple(sorted(Place(arm, task) for arm, task, work in works if work.spent(metric) == 0))
    if zero:
        text = f"{metric} is zero for a whole task, and a zero has no ratio"
        return RatioEvidence(None, None, totals, Problem("ERR_STATS_ZERO_VALUE", text, zero))
    per_task = _ratio_bounds(pairs, metric, per_solved=False)
    if totals is None:
        text = "an arm has no verified success, so there is no value per solved task"
        return RatioEvidence(per_task, None, None, Problem("ERR_STATS_NO_SUCCESS", text))
    return RatioEvidence(per_task, _ratio_bounds(pairs, metric, per_solved=True), totals, None)


def _totals(pairs: Sequence[_Pair], metric: Metric) -> float | None:
    """The total per verified success of the candidate by that of the baseline."""

    def per_solved(works: Sequence[_Work]) -> float | None:
        solved = sum(row.solved for work in works for row in work.rows)
        return math.fsum(work.spent(metric) for work in works) / solved if solved else None

    ours = per_solved([pair.candidate for pair in pairs])
    theirs = per_solved([pair.baseline for pair in pairs])
    return ours / theirs if ours is not None and theirs else None


def _ratio_bounds(pairs: Sequence[_Pair], metric: Metric, *, per_solved: bool) -> Bounds:
    def sums(
        candidate_spent: Callable[[_Work], float],
        baseline_spent: Callable[[_Work], float],
        candidate_share: Callable[[_Work], float],
        baseline_share: Callable[[_Work], float],
    ) -> list[FamilySum]:
        tasks = []
        for pair in pairs:
            ours, theirs = candidate_spent(pair.candidate), baseline_spent(pair.baseline)
            if ours == 0 or theirs == 0:
                return []  # only incidents are left here, so this side has no data
            shares = (
                (candidate_share(pair.candidate), baseline_share(pair.baseline))
                if per_solved
                else (1.0, 1.0)
            )
            tasks.append((pair.family, math.log(ours) - math.log(theirs), *shares))
        return _by_family(tasks)

    def spent(work: _Work) -> float:
        return work.spent(metric)

    def sound(work: _Work) -> float:
        return work.spent_without_incidents(metric)

    def share(work: _Work) -> float:
        return work.share

    def at_best(work: _Work) -> float:
        return work.share_at_best

    return Bounds.of(
        sums(spent, spent, share, share),
        RATIO_FLOOR,
        low=sums(sound, spent, at_best, share),
        high=sums(spent, sound, share, at_best),
    )
