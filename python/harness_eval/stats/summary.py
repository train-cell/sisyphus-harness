"""The totals of one arm (plan §11.3, H8). Nothing is left out: a failed, cut-off or crashed
attempt is in the count and in the cost."""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Sequence

from harness_eval.stats.effects import RATIOS, value_of
from harness_eval.stats.plan import Metric
from harness_eval.stats.result import ArmSummary, ValueSummary
from harness_eval.stats.rows import OUTCOMES, AttemptRow, Table

# With fewer values a percentile says more than the data does. The runner uses the same numbers.
MIN_VALUES = {50: 5, 95: 20}


def summarize(table: Table, arm: str) -> ArmSummary:
    rows = table.arm(arm)
    outcomes = Counter(row.outcome for row in rows)
    walls = Counter(row.isolation for row in rows if row.isolation is not None)
    solved = sum(row.solved for row in rows)
    return ArmSummary(
        arm=arm,
        attempts=len(rows),
        solved=solved,
        incidents=sum(row.incident for row in rows),
        outcomes={name: outcomes[name] for name in OUTCOMES},
        isolation=dict(sorted(walls.items())),
        values={metric: _summary(rows, metric, solved) for metric in RATIOS},
        undefined=None if solved else "no verified success",
    )


def _summary(rows: Sequence[AttemptRow], metric: Metric, solved: int) -> ValueSummary:
    values = [value_of(row, metric) for row in rows]
    known = sorted(value for value in values if value is not None)
    total = math.fsum(known) if len(known) == len(values) else None
    return ValueSummary(
        known=len(known),
        unknown=len(values) - len(known),
        total=total,
        known_total=math.fsum(known),
        per_solved=None if total is None or solved == 0 else total / solved,
        p50=_percentile(known, 50),
        p95=_percentile(known, 95),
    )


def _percentile(ordered: Sequence[float], share: int) -> float | None:
    """Nearest rank, so the value is one that was measured."""
    if len(ordered) < MIN_VALUES[share]:
        return None
    return ordered[math.ceil(share * len(ordered) / 100) - 1]
