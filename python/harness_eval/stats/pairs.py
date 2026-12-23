"""The work of two arms on the same tasks, paired by task (plan §11.3, §11.4).

Every attempt counts. An incident on our side counts against the claim that it could help. For "the
candidate is better" a repetition with an incident of the candidate is not solved, also when a later
attempt solved it. One of the baseline is solved and costs nothing, whatever a later attempt cost.
For "worse" it is the other way round.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from harness_eval.stats.bounds import Family, mean
from harness_eval.stats.plan import Metric
from harness_eval.stats.result import Place
from harness_eval.stats.rows import AttemptRow, Table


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
class Work:
    """What one arm did on one task."""

    rows: tuple[AttemptRow, ...]
    repetitions: int

    @property
    def share(self) -> float:
        """Every attempt is in the denominator."""
        return sum(row.solved for row in self.rows) / len(self.rows)

    @property
    def solved(self) -> float:
        """The share of the repetitions that were solved in the end."""
        return len(self._solved_in) / self.repetitions

    @property
    def solved_at_worst(self) -> float:
        return len(self._solved_in - self._cut_in) / self.repetitions

    @property
    def solved_at_best(self) -> float:
        return len(self._solved_in | self._cut_in) / self.repetitions

    @property
    def _solved_in(self) -> set[int]:
        return {row.repetition for row in self.rows if row.solved}

    @property
    def _cut_in(self) -> set[int]:
        """The repetitions that an incident of ours has touched."""
        return {row.repetition for row in self.rows if row.incident}

    def total(self, metric: Metric) -> float:
        return math.fsum(value_of(row, metric) or 0 for row in self.rows)

    def spent(self, metric: Metric, typical: float) -> float:
        """Every attempt, for each repetition, in units of the typical value."""
        return self.total(metric) / typical / self.repetitions

    def spent_at_least(self, metric: Metric, typical: float, limit: float) -> float:
        """The same with no attempt above the limit, and without the repetitions that an incident of
        ours has touched. The attempt after an incident says nothing safe either: whoever calls a
        cheap attempt an incident until a dear one comes would make this arm look dear."""
        values = (
            value_of(row, metric) or 0 for row in self.rows if row.repetition not in self._cut_in
        )
        return math.fsum(min(value / typical, limit) for value in values) / self.repetitions


@dataclass(frozen=True)
class Pair:
    task: str
    family: str
    baseline: Work
    candidate: Work

    @property
    def rows(self) -> tuple[AttemptRow, ...]:
        return (*self.baseline.rows, *self.candidate.rows)


def pair_up(table: Table, baseline: str, candidate: str) -> list[Pair]:
    """One pair for each task that is judged. Both arms must have every repetition."""
    repetitions = table.plan.repetitions
    return [
        Pair(
            task,
            facts.family,
            Work(table.of(baseline, task), repetitions),
            Work(table.of(candidate, task), repetitions),
        )
        for task, facts in table.plan.facts.items()
    ]


def by_family(pairs: Iterable[Pair], numbers: Callable[[Pair], Family]) -> list[Family]:
    """The mean of each number over the tasks of a family. So every family counts once, whatever
    its number of tasks."""
    groups: dict[str, list[Family]] = {}
    for pair in pairs:
        groups.setdefault(pair.family, []).append(numbers(pair))
    return [mean(group) for group in groups.values()]


def places(rows: Iterable[AttemptRow]) -> tuple[Place, ...]:
    return tuple(sorted({Place(row.arm, row.task, row.repetition) for row in rows}))
