"""Accounting of arena attempts (plan §8.5, §11.3, H8).

Every attempt is in the numerator: failed, timed-out, cut-off and crashed runs cost money too. The
denominator is the number of verified successes (outcome solved). A group with none is undefined,
and its totals are still reported. An unknown part of a sum makes the sum unknown.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import encode_named
from harness_protocol.run_generated import Usage

from harness_eval.arena.record import METRICS, Attempt
from harness_eval.graders.sandbox import NONE
from harness_eval.usage import (
    billing_label,
    count,
    refused_numbers,
    sum_counts,
    total_usage,
)

OUTCOMES = ("solved", "failed", "timeout", "crashed")
# Below these sample counts a percentile says more than the data does, so it is not shown.
MIN_SAMPLES = {50: 5, 95: 20}
SOLVED = "solved"


def percentile(values: list[int], pct: int) -> int | None:
    """Nearest-rank percentile, or None when there are too few samples for it."""
    if len(values) < MIN_SAMPLES[pct]:
        return None
    ordered = sorted(values)
    rank = math.ceil(pct / 100 * len(ordered))
    return ordered[rank - 1]


@dataclass(frozen=True)
class Measured:
    """One metric over the attempts of an arm. `samples` of `attempts` values were known; the rest
    is missing and may be different, so the reader sees how many there are."""

    samples: int
    attempts: int
    total: int | None
    p50: int | None
    p95: int | None


def _measured(name: str, values: list[int | None]) -> Measured:
    known = [value for value in values if value is not None]
    total = count(sum_counts(values), f"the sum of {name}")
    return Measured(len(known), len(values), total, percentile(known, 50), percentile(known, 95))


@dataclass
class GroupReport:
    arm: str
    attempts: int = 0
    interrupted: int = 0
    ungraded: int = 0
    over_budget: int = 0
    solved: int = 0
    outcomes: dict[str, int] = field(default_factory=dict)
    isolation: dict[str, int] = field(default_factory=dict)
    cells: int = 0
    solved_first_try: int = 0
    solved_final: int = 0
    usage: Usage | None = None
    billing: str = "unknown"
    cost_usd_total: float | None = None
    cost_usd_per_success: float | None = None
    tokens_per_success: float | None = None
    input_uncached_total: int | None = None
    input_cached_total: int | None = None
    cache_write_total: int | None = None
    output_total: int | None = None
    metrics: dict[str, Measured] = field(default_factory=dict)
    undefined_reason: str | None = None

    def to_json(self) -> dict[str, Any]:
        data = {name: value for name, value in vars(self).items() if name != "usage"}
        data["usage_total"] = None if self.usage is None else encode_named("Usage", self.usage)
        data["metrics"] = {name: asdict(value) for name, value in self.metrics.items()}
        return data


@dataclass
class Report:
    """`warnings` name the sums that no record can hold, which are therefore unknown."""

    groups: dict[str, GroupReport]
    warnings: tuple[str, ...] = ()

    def to_json(self) -> dict[str, Any]:
        return {"groups": {arm: group.to_json() for arm, group in sorted(self.groups.items())}}


def report(attempts: Sequence[Attempt]) -> Report:
    """One group per arm, in the order of the attempt numbers, so that first tries are right."""
    by_arm: dict[str, list[Attempt]] = {}
    for item in sorted(attempts, key=lambda item: item.record.attempt):
        by_arm.setdefault(item.arm, []).append(item)
    groups: dict[str, GroupReport] = {}
    warnings: list[str] = []
    for arm, items in by_arm.items():
        with refused_numbers() as refused:
            groups[arm] = _group(arm, items)
        warnings += [f"{text} in the totals of {arm}" for text in refused]
    return Report(groups, tuple(warnings))


def _group(arm: str, items: list[Attempt]) -> GroupReport:
    records = [item.record for item in items]
    outcomes: Counter[str] = Counter(record.outcome for record in records)
    solved = outcomes[SOLVED]
    usage = total_usage(record.usage for record in records)
    group = GroupReport(
        arm=arm,
        attempts=len(records),
        interrupted=sum(1 for item in items if item.interrupted),
        ungraded=sum(1 for item in items if item.ungraded),
        over_budget=sum(1 for item in items if item.over_budget),
        solved=solved,
        outcomes={name: outcomes[name] for name in OUTCOMES},
        isolation=_walls(items),
        usage=usage,
        billing=billing_label(usage),
        input_uncached_total=usage.input_uncached_tokens,
        input_cached_total=usage.input_cached_tokens,
        cache_write_total=usage.cache_write_tokens,
        output_total=usage.output_tokens,
        cost_usd_total=usage.cost_usd,
    )
    _cells(group, records)
    group.metrics = {
        name: _measured(name, [getattr(item.metrics, name) for item in items]) for name in METRICS
    }
    group.metrics["turns"] = _measured("turns", [record.turns for record in records])
    group.metrics["tool_errors"] = _measured("tool_errors", [r.tool_errors for r in records])
    if solved == 0:
        group.undefined_reason = "no verified success"
        return group
    group.cost_usd_per_success = _divided(group.cost_usd_total, solved)
    tokens = _tokens(usage)
    group.tokens_per_success = None if tokens is None else tokens / solved
    return group


def _walls(items: Sequence[Attempt]) -> dict[str, int]:
    """How many attempts were judged behind which wall. Where no judged code ran, none stands."""
    return dict(
        sorted(Counter(wall for i in items if (wall := i.record.isolation) is not None).items())
    )


def isolation_warnings(attempts: Sequence[Attempt]) -> list[str]:
    """What the walls around the judged code mean for the run. The numbers stay as they are, but a
    promotion must refuse them (decision D15)."""
    walls = _walls(attempts)
    found: list[str] = []
    if NONE in walls:
        numbers = [item.record.attempt for item in attempts if item.record.isolation == NONE]
        found.append(
            f"ERR_ISOLATION_NONE: no sandbox stood around the judged code of the attempts {numbers}"
            ", so it could read the right values; these numbers are no ground for a promotion"
        )
    if len(walls) > 1:
        found.append(
            "ERR_ISOLATION_DIFFERS: the attempts were not judged behind the same wall: "
            + ", ".join(f"{name} {count} times" for name, count in walls.items())
        )
    return found


def _cells(group: GroupReport, records: list[ArenaAttempt]) -> None:
    first: dict[tuple[str, int], str] = {}
    final: dict[tuple[str, int], bool] = {}
    for record in records:
        cell = (record.task_id, record.repetition)
        first.setdefault(cell, record.outcome)
        final[cell] = final.get(cell, False) or record.outcome == SOLVED
    group.cells = len(first)
    group.solved_first_try = sum(1 for outcome in first.values() if outcome == SOLVED)
    group.solved_final = sum(1 for done in final.values() if done)


def _divided(total: float | None, count: int) -> float | None:
    return None if total is None else total / count


def _tokens(usage: Usage) -> int | None:
    return sum_counts((usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens))


def all_in_cost(
    group: GroupReport, overhead: Mapping[str, float | None], *, per_success: bool = False
) -> float | None:
    """The arm's cost plus evaluation and background work, optionally per verified success.
    An unknown part of the overhead, or an unknown arm cost, makes the result unknown."""
    if group.cost_usd_total is None or any(value is None for value in overhead.values()):
        return None
    total = group.cost_usd_total + sum(value for value in overhead.values() if value is not None)
    if not per_success:
        return total
    if group.solved == 0:
        return None
    return total / group.solved
