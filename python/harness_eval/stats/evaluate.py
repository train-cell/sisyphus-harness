"""The way from rows to a result. A report and a gate need nothing else of this package.

    evaluate(rows, plan).of("candidate").verdict

The same rows give the same bytes in every order: the rows are sorted first, sums are exact, and
the draws come from a fixed seed.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, fields, is_dataclass

from harness_protocol.canonical import canonical_json

from harness_eval.stats import bounds
from harness_eval.stats.bounds import Bounds
from harness_eval.stats.effects import RATIOS, Evidence, RatioEvidence, compare
from harness_eval.stats.plan import ALPHA, ComparisonPlan, Metric
from harness_eval.stats.result import (
    ArmSummary,
    Comparison,
    Decision,
    Effect,
    NoiseBand,
    Problem,
    RatioResult,
)
from harness_eval.stats.rows import AttemptRow, Table, read_rows
from harness_eval.stats.summary import summarize
from harness_eval.stats.verdict import decide

VERSION = 1
# The last bits of a logarithm differ between systems. So many digits are the same everywhere.
_DIGITS = 12


@dataclass(frozen=True)
class Evaluation:
    """`evidence` holds the effects with their draws, for a caller that asks for another level. It
    is not part of the text."""

    plan: ComparisonPlan
    arms: tuple[ArmSummary, ...]
    noise: NoiseBand
    comparisons: tuple[Comparison, ...]
    evidence: tuple[Evidence, ...]

    def of(self, candidate: str) -> Comparison:
        return next(item for item in self.comparisons if item.candidate == candidate)

    def arm(self, name: str) -> ArmSummary:
        return next(item for item in self.arms if item.arm == name)

    def to_json(self) -> dict[str, object]:
        plan = _plain(self.plan)
        assert isinstance(plan, dict)
        claim = self.plan.claim
        plan["claim"] = {"label": claim.label, "margin": claim.margin, "pairs": claim.pairs}
        return {
            "version": VERSION,
            "method": {
                "bounds": bounds.METHOD,
                "seed": bounds.SEED,
                "draws": bounds.DRAWS,
                "level": ALPHA,
                "minimum_families": bounds.MIN_FAMILIES,
                "unseen_family_ratio": bounds.UNSEEN_RATIO,
            },
            "plan": plan,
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
    noise = _noise_band(table)
    evidence = tuple(compare(table, plan.baseline, name) for name in plan.candidates)
    decisions = decide(plan, evidence, noise)
    costs = {arm.arm: arm.values[Metric.COST].total for arm in arms}
    comparisons = tuple(
        _comparison(plan, item, decision, _sum(costs[plan.baseline], costs[item.candidate]))
        for item, decision in zip(evidence, decisions, strict=True)
    )
    return Evaluation(plan, arms, noise, comparisons, evidence)


def _noise_band(table: Table) -> NoiseBand:
    """Each declared arm against its own second run. The widest band counts."""
    pairs = table.plan.noise
    evidence = [compare(table, first, again) for first, again in pairs]
    problems = [problem for item in evidence for problem in item.problems]
    if problems or not pairs:
        return NoiseBand(None, dict.fromkeys(RATIOS), pairs, tuple(problems))
    holes = [
        ratio.problem
        for item in evidence
        for ratio in item.ratios.values()
        if ratio.problem is not None
    ]
    ratios = {metric: _widest(evidence, metric) for metric in RATIOS}
    return NoiseBand(
        success=_widest(evidence, Metric.SUCCESS),
        ratios={m: None if width is None else math.exp(width) for m, width in ratios.items()},
        pairs=pairs,
        problems=tuple(holes),
    )


def _widest(evidence: Sequence[Evidence], metric: Metric) -> float | None:
    """The largest difference that some pair does not exclude, in either direction. The difference
    that was seen is no measure: two runs can be equal by luck."""
    effects = [item.bounds(metric) for item in evidence]
    limits = [
        abs(limit)
        for effect in effects
        for limit in ((math.inf,) if effect is None else (effect.lower(), effect.upper()))
    ]
    widest = max(limits)
    return None if math.isinf(widest) else widest


def _comparison(
    plan: ComparisonPlan, item: Evidence, decision: Decision, cost: float | None
) -> Comparison:
    return Comparison(
        candidate=item.candidate,
        primary=plan.primary,
        verdict=decision.verdict,
        reasons=decision.reasons,
        p=decision.p,
        p_corrected=decision.p_corrected,
        level=decision.level,
        tasks=item.tasks,
        families=item.families,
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
        return RatioResult(None, None, None, problems[0])
    return RatioResult(
        per_task=_effect(found.per_task, is_ratio=True),
        per_solved=_effect(found.per_solved, is_ratio=True),
        totals=found.totals,
        problem=found.problem,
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
