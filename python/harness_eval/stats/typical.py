"""Typical values from an earlier run of the baseline (plan §11.3, D17)."""

from __future__ import annotations

from collections.abc import Iterable
from statistics import median

from harness_eval.stats.errors import StatsError
from harness_eval.stats.facts import Typical
from harness_eval.stats.pairs import value_of
from harness_eval.stats.plan import Metric
from harness_eval.stats.rows import AttemptRow


def typical_values(
    rows: Iterable[AttemptRow], arm: str, metric: Metric, run_sha256: str
) -> Typical:
    """The median attempt of each task, so that one loop in the earlier run does not raise the
    limit. An unknown value has no place in a median, so it is refused."""
    values: dict[str, list[float]] = {}
    for row in rows:
        if row.arm != arm or row.incident:
            continue
        value = value_of(row, metric)
        if value is None:
            raise StatsError("ERR_STATS_UNKNOWN_VALUE", f"task {row.task!r}: unknown {metric}")
        values.setdefault(row.task, []).append(value)
    return Typical(run_sha256, {task: median(found) for task, found in values.items()})
