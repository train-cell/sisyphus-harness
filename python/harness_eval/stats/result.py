"""What an evaluation says: plain values that a report can print and a gate can read.

A bound that does not exist is None. Differences of success are shares, so 0.1 is ten points;
cost, tokens and time are ratios, candidate to baseline, so 0.85 is 15% less.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from harness_protocol.eval_generated import Verdict

from harness_eval.stats.plan import Metric


@dataclass(frozen=True, order=True)
class Place:
    """Where something is missing or unknown. Without a repetition the whole task is meant."""

    arm: str
    task: str
    repetition: int | None = None


@dataclass(frozen=True)
class Problem:
    """Something that keeps a number or a win from being made, with every place."""

    code: str
    message: str
    places: tuple[Place, ...] = ()


@dataclass(frozen=True)
class Reason:
    code: str
    text: str


@dataclass(frozen=True)
class Effect:
    """An estimate with its two one-sided 95% bounds."""

    estimate: float
    lower: float | None
    upper: float | None


@dataclass(frozen=True)
class RatioResult:
    """Candidate to baseline for cost, tokens or time.

    `per_task` is the geometric mean of the paired ratios for the same tasks. `per_solved` divides
    it by the ratio of the solved shares, and it is the one that decides. `totals` is the plain sum
    per verified success of one arm by that of the other.
    """

    per_task: Effect | None
    per_solved: Effect | None
    totals: float | None
    problem: Problem | None


@dataclass(frozen=True)
class NoiseBand:
    """The largest difference between two runs of one arm that the data does not exclude: a share
    for success and a factor from 1 up for each ratio. None means that it was not measured."""

    success: float | None
    ratios: Mapping[Metric, float | None]
    pairs: tuple[tuple[str, str], ...] = ()
    problems: tuple[Problem, ...] = ()


@dataclass(frozen=True)
class ValueSummary:
    """One metric over every attempt of an arm. One unknown value makes the total unknown."""

    known: int
    unknown: int
    total: float | None
    known_total: float
    per_solved: float | None
    p50: float | None
    p95: float | None


@dataclass(frozen=True)
class ArmSummary:
    arm: str
    attempts: int
    solved: int
    incidents: int
    outcomes: Mapping[str, int]
    isolation: Mapping[str, int]
    values: Mapping[Metric, ValueSummary]
    undefined: str | None


@dataclass(frozen=True)
class Decision:
    """The verdict with its reasons, first what speaks against a win. `p` is the chance to see so
    much support for the claim when it is false, or 1 when something other than chance stands
    against it. `p_corrected` is the same after the correction for the declared candidates, and a
    win needs it at `level` or below."""

    verdict: Verdict
    reasons: tuple[Reason, ...]
    p: float
    p_corrected: float
    level: float


@dataclass(frozen=True)
class Comparison:
    """One candidate against the baseline. `wins`, `losses` and `ties` count tasks."""

    candidate: str
    primary: Metric
    verdict: Verdict
    reasons: tuple[Reason, ...]
    p: float
    p_corrected: float
    level: float
    tasks: int
    families: int
    repetitions: int
    wins: int
    losses: int
    ties: int
    success: Effect | None
    ratios: Mapping[Metric, RatioResult]
    protected_lost: tuple[str, ...]
    cost_usd: float | None
    problems: tuple[Problem, ...]
