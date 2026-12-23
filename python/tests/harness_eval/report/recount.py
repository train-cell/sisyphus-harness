"""The numbers of the report once more, from the stored tables and in another way (row R27).

Nothing here comes from `harness_eval`. The tables are read line by line, the sums are loops, and
the bounds come from a simulation that is built differently: the weights of the families are
exponential numbers divided by their sum, drawn with another seed and without the balanced draws
of the package.
"""

from __future__ import annotations

import json
import math
import random
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import Any

# The 95% point of Student t with 29 degrees of freedom (NIST/SEMATECH e-Handbook, 1.3.6.7.2).
T_29 = 1.699127
DRAWS = 40_000
# How far a share of 5% may lie from 5% among so many draws: four standard errors.
LUCK = 4 * math.sqrt(0.05 * 0.95 / DRAWS)
# The package counts three standard errors of its own 9,999 draws against every claim.
CAUTION = 0.006

Row = dict[str, Any]
# What the candidate spent and solved in a family, and what the baseline spent and solved.
Family = tuple[float, float, float, float]


@dataclass(frozen=True)
class Bound:
    """The two ways to a bound, for the gain of one claim. The report gives the lower one."""

    estimate: float
    by_jackknife: float
    draws: Sequence[float]

    def share_at_most(self, gain: float) -> float:
        return sum(value <= gain for value in self.draws) / len(self.draws)

    def is_met(self, reported: float, rounding: float) -> bool:
        """Whether a reported bound is the one of these data: at the jackknife or at the 5% point
        of the draws, whichever is lower."""
        low = self.share_at_most(reported - rounding)
        high = self.share_at_most(reported + rounding)
        if abs(reported - self.by_jackknife) <= rounding:
            return low <= 0.05 + LUCK
        is_lower = reported < self.by_jackknife
        return is_lower and high >= 0.05 - LUCK - CAUTION and low <= 0.05 + LUCK


class Recount:
    def __init__(self, folder: Path) -> None:
        self.record: dict[str, Any] = json.loads((folder / "record.json").read_text("utf-8"))
        self.tables: dict[str, list[Row]] = {}
        for path in sorted(folder.glob("*.jsonl")):
            names, *rows = map(json.loads, path.read_text(encoding="utf-8").splitlines())
            self.tables[path.stem] = [dict(zip(names, row, strict=True)) for row in rows]
        self.earlier = [*self.tables["earlier-dev"], *self.tables["earlier-frozen"]]
        self.main = [*self.tables["main-dev"], *self.tables["main-frozen"]]
        tasks = [task for suite in self.record["suites"].values() for task in suite["tasks"]]
        self.family = {task["task"]: task["family"] for task in tasks}
        self.protected = {task["task"] for task in tasks if task["protected"]}
        self.repetitions = 1 + max(row["repetition"] for row in self.main)
        # The formulas below are the plain ones. They hold only when nothing went wrong.
        assert all(row["incident"] is False for row in self.main)
        assert all(row["over_budget"] is False for row in self.main)

    @staticmethod
    def value(row: Row, metric: str) -> float:
        if metric == "cost":
            return float(row["cost_usd"])
        return float(
            row["input_uncached_tokens"] + row["input_cached_tokens"] + row["output_tokens"]
        )

    def of(self, arm: str, task: str | None = None) -> list[Row]:
        return [row for row in self.main if row["arm"] == arm and task in (None, row["task"])]

    def spent(self, arm: str, metric: str, task: str | None = None) -> float:
        return sum(self.value(row, metric) for row in self.of(arm, task))

    def solved(self, arm: str, task: str | None = None) -> int:
        return sum(row["outcome"] == "solved" for row in self.of(arm, task))

    def per_solved(self, arm: str, metric: str) -> float:
        return self.spent(arm, metric) / self.solved(arm)

    def typical(self, task: str, metric: str) -> float:
        values = sorted(self.value(row, metric) for row in self.earlier if row["task"] == task)
        assert len(values) == 3
        return values[1]

    def today(self, task: str, metric: str) -> float:
        values = sorted(self.value(row, metric) for row in self.of("baseline-again", task))
        assert len(values) == 4
        return (values[1] + values[2]) / 2

    def percentile(self, arm: str, metric: str, share: int) -> float:
        """The smallest value that at least so many of 100 attempts do not exceed."""
        values = [self.value(row, metric) for row in self.of(arm)]
        return min(v for v in values if 100 * sum(w <= v for w in values) >= share * len(values))

    def by_family(self, number: Callable[[str], float]) -> dict[str, float]:
        """The mean over the tasks of each family."""
        found: dict[str, list[float]] = {}
        for task, family in self.family.items():
            found.setdefault(family, []).append(number(task))
        return {family: sum(values) / len(values) for family, values in found.items()}

    def differences(self, arm: str, other: str = "baseline") -> list[float]:
        """The difference of the shares that are solved, for each family."""
        found = self.by_family(
            lambda task: (self.solved(arm, task) - self.solved(other, task)) / self.repetitions
        )
        return list(found.values())

    def families(
        self, arm: str, metric: str, unit: Callable[[str, str], float], other: str = "baseline"
    ) -> list[Family]:
        ours, theirs = self._work(arm, metric, unit), self._work(other, metric, unit)
        return [(*ours[family], *theirs[family]) for family in ours]

    def _work(
        self, arm: str, metric: str, unit: Callable[[str, str], float]
    ) -> dict[str, tuple[float, float]]:
        """What an arm spent and solved in each family, for one repetition."""
        times = self.repetitions
        spent = self.by_family(lambda task: self.spent(arm, metric, task) / unit(task, metric))
        solved = self.by_family(lambda task: float(self.solved(arm, task)))
        return {family: (spent[family] / times, solved[family] / times) for family in spent}

    def ratio(self, arm: str, metric: str, unit: Callable[[str, str], float]) -> float:
        columns = zip(*self.families(arm, metric, unit), strict=True)
        spent, solved, other_spent, other_solved = map(sum, columns)
        return (spent / solved) / (other_spent / other_solved)

    def geometric(self, arm: str, metric: str) -> float:
        found = self.by_family(
            lambda task: math.log(
                self.spent(arm, metric, task) / self.spent("baseline", metric, task)
            )
        )
        return math.exp(sum(found.values()) / len(found))

    @cached_property
    def _weights(self) -> list[list[float]]:
        """One weight for each family and one for a family that nobody saw."""
        source = random.Random("another way")
        found = []
        for _ in range(DRAWS):
            parts = [source.expovariate(1.0) for _ in range(len(set(self.family.values())) + 1)]
            total = sum(parts)
            found.append([part / total for part in parts])
        return found

    def success(self, arm: str, *, better: bool) -> Bound:
        """The gain "more solved" or "fewer solved". The unseen family loses everything."""
        sign = 1 if better else -1
        values = [sign * value for value in self.differences(arm)]
        return self._bound([(value,) for value in values], (-1.0,), lambda means: means[0])

    def saving(self, arm: str, metric: str, *, cheaper: bool) -> Bound:
        """The logarithm of how many times as much the other arm spends per solved task. In the
        unseen family the arm of the claim spends the limit and solves nothing, and the other one
        solves everything for nothing."""
        rows: list[tuple[float, ...]] = list(self.families(arm, metric, self.typical))
        if not cheaper:
            rows = [(c, d, a, b) for a, b, c, d in rows]
        return self._bound(rows, (float(self.record["plan"]["limit"]), 0.0, 0.0, 1.0), _log_saving)

    def _bound(
        self,
        rows: list[tuple[float, ...]],
        unseen: tuple[float, ...],
        gain: Callable[[Sequence[float]], float],
    ) -> Bound:
        columns = list(zip(*rows, strict=True))
        estimate = gain([sum(column) / len(rows) for column in columns])
        whole = [[*column, worst] for column, worst in zip(columns, unseen, strict=True)]
        draws = [
            gain([math.sumprod(weights, column) for column in whole]) for weights in self._weights
        ]
        return Bound(estimate, estimate - T_29 * _error(rows, gain), draws)

    def band(self, metric: str | None) -> float:
        """The largest difference between the two runs of the baseline that is not excluded: a
        share, or the logarithm of a factor."""
        if metric is None:
            rows: list[tuple[float, ...]] = [(v,) for v in self.differences("baseline-again")]
            estimate, error = sum(v for (v,) in rows) / len(rows), _error(rows, lambda m: m[0])
        else:
            rows = list(self.families("baseline-again", metric, self.typical))
            estimate = _log_saving([sum(column) / len(rows) for column in zip(*rows, strict=True)])
            error = _error(rows, _log_saving)
        return abs(estimate) + T_29 * error


def _log_saving(means: Sequence[float]) -> float:
    spent, solved, other_spent, other_solved = means
    return math.log((other_spent / other_solved) / (spent / solved))


def _error(rows: list[tuple[float, ...]], gain: Callable[[Sequence[float]], float]) -> float:
    """The standard error from leaving out one family after the other."""
    assert len(rows) == 30  # the number behind T_29
    without = []
    for left_out in range(len(rows)):
        kept = rows[:left_out] + rows[left_out + 1 :]
        without.append(gain([sum(column) / len(kept) for column in zip(*kept, strict=True)]))
    middle = sum(without) / len(without)
    return math.sqrt((len(rows) - 1) / len(rows) * sum((v - middle) ** 2 for v in without))
