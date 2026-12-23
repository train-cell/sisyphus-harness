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


@dataclass(frozen=True, order=True)
class RunUsed:
    """A run that the rows come from. A whole run that was kept back cannot be seen in the rows, so
    these are compared with the register of all runs."""

    run_sha256: str
    suite_sha256: str
    attempts: int


@dataclass(frozen=True)
class Effect:
    """An estimate with its two one-sided 95% bounds."""

    estimate: float
    lower: float | None
    upper: float | None


@dataclass(frozen=True)
class RatioResult:
    """Candidate to baseline for cost, tokens or time.

    `per_solved` is the one that decides: the total per verified success in units of the typical
    value of each task, every family once. `totals` is the same in plain units, so the large tasks
    decide it. `today` is the same once more, in units of what the second run of the baseline needed
    in this very run. Neither of the two may contradict a saving. `geometric_mean` is the ratio on a
    usual task, per attempt; it is a description and decides nothing. `problem` says why a number is
    missing.
    """

    per_solved: Effect | None
    totals: float | None
    today: float | None
    geometric_mean: float | None
    problem: Problem | None


@dataclass(frozen=True)
class NoiseBand:
    """The largest difference between two runs of one arm that the ordinary bound does not exclude:
    a share for success and a factor from 1 up for each ratio. None means that it was not measured.

    It is a second fence and no measure of all noise. Where families are always or never solved, two
    runs are often equal by luck, and up to 16% of further runs of the same arm differ by more. The
    proof of a claim is its own bound."""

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
    """One candidate against the baseline. `pairs` are runs of a task with both arms, and `wins`,
    `losses` and `ties` count tasks. Below `families_at_least` the margin of the claim cannot be
    excluded, even when nothing is lost. `remarks` say how far the verdict reaches, whatever it is,
    and every report prints them next to it."""

    candidate: str
    primary: Metric
    verdict: Verdict
    reasons: tuple[Reason, ...]
    remarks: tuple[Reason, ...]
    p: float
    p_corrected: float
    level: float
    pairs: int
    tasks: int
    families: int
    families_at_least: int
    repetitions: int
    wins: int
    losses: int
    ties: int
    success: Effect | None
    ratios: Mapping[Metric, RatioResult]
    protected_lost: tuple[str, ...]
    cost_usd: float | None
    problems: tuple[Problem, ...]
