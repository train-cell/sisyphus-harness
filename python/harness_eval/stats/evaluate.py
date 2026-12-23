"""The way from rows to a result. A report and a gate need nothing else of this package.

    evaluate(rows, plan).of("candidate").verdict

The same rows give the same bytes in every order: the rows are sorted first, sums are exact, and
the draws come from a fixed seed.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, fields, is_dataclass

from harness_protocol.canonical import canonical_json

from harness_eval.stats import bounds
from harness_eval.stats.bounds import Bounds
from harness_eval.stats.effects import Evidence, compare
from harness_eval.stats.noise import noise_band
from harness_eval.stats.plan import ALPHA, RATIOS, WEIGHTING, ComparisonPlan, Metric
from harness_eval.stats.ratios import RatioEvidence
from harness_eval.stats.remarks import remarks_for
from harness_eval.stats.result import (
    ArmSummary,
    Comparison,
    Decision,
    Effect,
    NoiseBand,
    Problem,
    RatioResult,
    Reason,
    RunUsed,
)
from harness_eval.stats.rows import AttemptRow, Table, read_rows
from harness_eval.stats.summary import summarize
from harness_eval.stats.verdict import decide

VERSION = 3
# The last bits of a logarithm differ between systems. So many digits are the same everywhere.
_DIGITS = 12


@dataclass(frozen=True)
class Evaluation:
    """`evidence` holds the effects with their draws, for a caller that asks for another level. It
    is not part of the text."""

    plan: ComparisonPlan
    runs: tuple[RunUsed, ...]
    arms: tuple[ArmSummary, ...]
    noise: NoiseBand
    comparisons: tuple[Comparison, ...]
    evidence: tuple[Evidence, ...]

    def of(self, candidate: str) -> Comparison:
        return next(item for item in self.comparisons if item.candidate == candidate)

    def arm(self, name: str) -> ArmSummary:
        return next(item for item in self.arms if item.arm == name)

    def to_json(self) -> dict[str, object]:
        return {
            "version": VERSION,
            "method": {
                "bounds": bounds.METHOD,
                "weighting": WEIGHTING,
                "seed": bounds.SEED,
                "draws": bounds.DRAWS,
                "level": ALPHA,
                "minimum_families": bounds.MIN_FAMILIES,
            },
            "plan": self.plan.to_json(),
            "plan_sha256": self.plan.digest(),
            "runs": _plain(self.runs),
            "arms": _plain(self.arms),
            "noise": _plain(self.noise),
            "comparisons": _plain(self.comparisons),
        }

    def text(self) -> str:
        """Canonical JSON: the same result has the same bytes."""
        return canonical_json(self.to_json())


def evaluate(rows: Iterable[AttemptRow], plan: ComparisonPlan) -> Evaluation:
    """Compare every declared candidate with the baseline. Rows that contradict the plan raise a
    `StatsError`; rows that are missing are named in the result."""
    table = read_rows(rows, plan)
    arms = tuple(summarize(table, arm) for arm in plan.arms)
    noise = noise_band(table)
    evidence = tuple(compare(table, plan.baseline, name) for name in plan.candidates)
    decisions = decide(plan, evidence, noise)
    costs = {arm.arm: arm.values[Metric.COST].total for arm in arms}
    comparisons = tuple(
        _comparison(
            plan,
            item,
            decision,
            remarks_for(plan, item.families, noise),
            _sum(costs[plan.baseline], costs[item.candidate]),
        )
        for item, decision in zip(evidence, decisions, strict=True)
    )
    return Evaluation(plan, _runs(table), arms, noise, comparisons, evidence)


def _runs(table: Table) -> tuple[RunUsed, ...]:
    counts = Counter(
        (row.run, row.suite_sha256) for rows in table.attempts.values() for row in rows
    )
    return tuple(sorted(RunUsed(run, suite, count) for (run, suite), count in counts.items()))


def _comparison(
    plan: ComparisonPlan,
    item: Evidence,
    decision: Decision,
    remarks: tuple[Reason, ...],
    cost: float | None,
) -> Comparison:
    return Comparison(
        candidate=item.candidate,
        primary=plan.primary,
        verdict=decision.verdict,
        reasons=decision.reasons,
        remarks=remarks,
        p=decision.p,
        p_corrected=decision.p_corrected,
        level=decision.level,
        pairs=item.pairs,
        tasks=item.tasks,
        families=item.families,
        families_at_least=plan.claim.families_at_least(decision.level),
        repetitions=plan.repetitions,
        wins=item.wins,
        losses=item.losses,
        ties=item.ties,
        success=_effect(item.success, is_ratio=False),
        ratios={metric: _ratio(item.ratios.get(metric), item.problems) for metric in RATIOS},
        protected_lost=item.protected_lost,
        cost_usd=cost,
        problems=item.problems,
    )


def _ratio(found: RatioEvidence | None, problems: Sequence[Problem]) -> RatioResult:
    if found is None:
        return RatioResult(None, None, None, None, problems[0])
    return RatioResult(
        per_solved=_effect(found.per_solved, is_ratio=True),
        totals=found.totals,
        today=found.today,
        geometric_mean=found.geometric,
        problem=found.problem or found.above_limit,
    )


def _effect(effect: Bounds | None, *, is_ratio: bool) -> Effect | None:
    if effect is None:
        return None
    values = [effect.estimate, effect.lower(), effect.upper()]
    if is_ratio:
        values = [math.exp(value) if math.isfinite(value) else math.inf for value in values]
    estimate, lower, upper = (value if math.isfinite(value) else None for value in values)
    assert estimate is not None
    return Effect(estimate, lower, upper)


def _sum(left: float | None, right: float | None) -> float | None:
    return None if left is None or right is None else math.fsum((left, right))


def _plain(value: object) -> object:
    """Dataclasses, tuples and mappings as JSON values, floats with the digits that count."""
    if isinstance(value, float):
        return float(f"{value:.{_DIGITS}g}")
    if is_dataclass(value) and not isinstance(value, type):
        return {field.name: _plain(getattr(value, field.name)) for field in fields(value)}
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, tuple | list):
        return [_plain(item) for item in value]
    return value
