"""Accounting of arena attempts (plan §8.5, §11.3, H8).

Every attempt is in the numerator: failed, timed-out, cut-off and crashed runs cost money too. The
denominator is the number of verified successes (outcome solved). A group with none is undefined,
and its totals are still reported. An unknown part of a sum makes the sum unknown.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import encode_named
from harness_protocol.run_generated import Usage

from harness_eval.usage import add_counts, total_usage

Attempt = tuple[str, ArenaAttempt]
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


@dataclass
class GroupReport:
    arm: str
    attempts: int = 0
    solved: int = 0
    outcomes: dict[str, int] = field(default_factory=dict)
    cells: int = 0
    solved_first_try: int = 0
    solved_final: int = 0
    usage: Usage | None = None
    cost_usd_total: float | None = None
    cost_usd_per_success: float | None = None
    tokens_per_success: float | None = None
    input_uncached_total: int | None = None
    input_cached_total: int | None = None
    output_total: int | None = None
    wall_ms_p50: int | None = None
    wall_ms_p95: int | None = None
    undefined_reason: str | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "arm": self.arm,
            "attempts": self.attempts,
            "solved": self.solved,
            "outcomes": self.outcomes,
            "cells": self.cells,
            "solved_first_try": self.solved_first_try,
            "solved_final": self.solved_final,
            "usage_total": None if self.usage is None else encode_named("Usage", self.usage),
            "cost_usd_total": self.cost_usd_total,
            "cost_usd_per_success": self.cost_usd_per_success,
            "tokens_per_success": self.tokens_per_success,
            "input_uncached_total": self.input_uncached_total,
            "input_cached_total": self.input_cached_total,
            "output_total": self.output_total,
            "wall_ms_p50": self.wall_ms_p50,
            "wall_ms_p95": self.wall_ms_p95,
            "undefined_reason": self.undefined_reason,
        }


@dataclass
class Report:
    groups: dict[str, GroupReport]

    def to_json(self) -> dict[str, Any]:
        return {"groups": {arm: group.to_json() for arm, group in sorted(self.groups.items())}}


def report(attempts: list[Attempt]) -> Report:
    """One group per arm. The list must be in attempt order, so that first tries are right."""
    by_arm: dict[str, list[ArenaAttempt]] = {}
    for arm, record in attempts:
        by_arm.setdefault(arm, []).append(record)
    return Report({arm: _group(arm, records) for arm, records in by_arm.items()})


def _group(arm: str, records: list[ArenaAttempt]) -> GroupReport:
    outcomes: Counter[str] = Counter(record.outcome for record in records)
    solved = outcomes[SOLVED]
    usage = total_usage(record.usage for record in records)
    group = GroupReport(
        arm=arm,
        attempts=len(records),
        solved=solved,
        outcomes={name: outcomes[name] for name in OUTCOMES},
        usage=usage,
        input_uncached_total=usage.input_uncached_tokens,
        input_cached_total=usage.input_cached_tokens,
        output_total=usage.output_tokens,
        cost_usd_total=usage.cost_usd,
    )
    _cells(group, records)
    walls = [record.wall_ms for record in records if record.wall_ms is not None]
    group.wall_ms_p50 = percentile(walls, 50)
    group.wall_ms_p95 = percentile(walls, 95)
    if solved == 0:
        group.undefined_reason = "no verified success"
        return group
    group.cost_usd_per_success = _divided(group.cost_usd_total, solved)
    tokens = _tokens(usage)
    group.tokens_per_success = None if tokens is None else tokens / solved
    return group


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
    parts = (usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens)
    total: int | None = 0
    for part in parts:
        total = add_counts(total, part)
    return total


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
