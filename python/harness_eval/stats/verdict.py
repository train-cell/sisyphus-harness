"""The one place where a verdict is made (plan §1.2, §4 rule 5, §10.3, §11.4, H11).

*Better* needs all of this:
- no problem in the rows, and a noise band;
- for cost, tokens or time: at least as many families as the claim needs pairs, a loss of success
  beyond the margin excluded, the upper bound of the ratio per solved task below the target, and
  the plain totals per solved task at or below it as well;
- for success: the lower bound of the difference above zero;
- an estimate outside the noise band, and no protected task lost;
- all of it at the level that is left after Holm and after the declared number of looks.

*Worse* needs rows without a problem and a loss of success that the bound supports, or a primary
ratio whose lower bound is above one, outside the band. The band does not excuse a loss of success,
the margin does not either, and no correction applies: it would only make a loss easier to hide.
A proven loss decides before every gain.

*Undecided* is everything else. It is not a pass.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

from harness_protocol.eval_generated import Verdict

from harness_eval.stats.bounds import MIN_FAMILIES, Bounds
from harness_eval.stats.effects import RATIOS, Evidence
from harness_eval.stats.plan import ALPHA, ComparisonPlan, Metric
from harness_eval.stats.result import Decision, NoiseBand, Problem, Reason


def holm(chances: Mapping[str, float]) -> dict[str, float]:
    """The step-down correction of Holm: the smallest chance is multiplied by the number of
    candidates, the next by one less, and none becomes smaller than the one before it."""
    corrected: dict[str, float] = {}
    largest = 0.0
    ordered = sorted(chances.items(), key=lambda item: (item[1], item[0]))
    for position, (name, chance) in enumerate(ordered):
        largest = max(largest, min(1.0, (len(ordered) - position) * chance))
        corrected[name] = largest
    return corrected


def decide(
    plan: ComparisonPlan, evidence: Sequence[Evidence], band: NoiseBand
) -> tuple[Decision, ...]:
    """One decision for each declared candidate, in the order of `evidence`."""
    level = ALPHA / plan.looks
    against = {item.candidate: _against(plan, item, band) for item in evidence}
    chances = {
        item.candidate: 1.0 if against[item.candidate] else _chance(plan, item) for item in evidence
    }
    corrected = holm({name: chances.get(name, 1.0) for name in plan.candidates})
    return tuple(
        _decision(
            plan,
            item,
            band,
            against[item.candidate],
            chances[item.candidate],
            corrected[item.candidate],
            level,
        )
        for item in evidence
    )


def _decision(
    plan: ComparisonPlan,
    item: Evidence,
    band: NoiseBand,
    against: list[Reason],
    chance: float,
    corrected: float,
    level: float,
) -> Decision:
    for_it, not_yet = _bounds_say(plan, item, level)
    if chance <= level < corrected:
        text = (
            f"the chance {chance:.4f} is {corrected:.4f} after the correction for "
            f"{len(plan.candidates)} declared candidates, and {level:.4f} is needed"
        )
        not_yet.append(Reason("several-candidates", text))
    losses = _losses(plan, item, band)
    verdict: Verdict = "undecided"
    if losses and not item.problems:
        verdict = "worse"
    elif corrected <= level:  # what stands against it has already made the chance 1
        verdict = "better"
    reasons = [*losses, *against, *not_yet, *for_it, *_side_effects(plan, item, band)]
    return Decision(verdict, tuple(reasons), chance, corrected, level)


def _against(plan: ComparisonPlan, item: Evidence, band: NoiseBand) -> list[Reason]:
    """What stands against a win and is no matter of chance."""
    found = [_reason(problem) for problem in item.problems]
    if item.families < MIN_FAMILIES:
        text = f"{item.families} families have no sound bound, {MIN_FAMILIES} are the least"
        found.append(Reason("few-families", text))
    if plan.primary is not Metric.SUCCESS:
        if item.families < plan.claim.pairs:
            text = (
                f"{item.families} independent pairs (one for each family), and the claim "
                f"{plan.claim.label!r} needs {plan.claim.pairs:,}"
            )
            found.append(Reason("sample-too-small", text))
        ratio = item.ratios.get(plan.primary)
        if ratio is not None and ratio.problem is not None:
            found.append(_reason(ratio.problem))
        if ratio is not None and ratio.totals is not None and ratio.totals > plan.target:
            text = (
                f"all attempts together cost {ratio.totals:.3f} times as much {plan.primary} per "
                f"solved task, and the target is {plan.target:g}"
            )
            found.append(Reason("totals-disagree", text))
    found += _noise(plan, item, band)
    if item.protected_lost:
        text = f"solved less often than before: {', '.join(item.protected_lost)}"
        found.append(Reason("protected-lost", text))
    return found


def _noise(plan: ComparisonPlan, item: Evidence, band: NoiseBand) -> list[Reason]:
    width = _width(band, plan.primary)
    if width is None:
        text = f"no noise band was measured for {plan.primary}, so no difference counts"
        return [Reason("ERR_STATS_NO_BAND", text)]
    effect = item.bounds(plan.primary)
    if effect is None or _gain(plan.primary, effect) > width:
        return []
    text = "the difference is not larger than that between two runs of the same arm"
    return [Reason("gain-inside-noise", text)]


def _chance(plan: ComparisonPlan, item: Evidence) -> float:
    """The largest chance among the parts that must all hold. That keeps the whole claim at the
    level of one part."""
    parts = [chance for _, _, chance in _parts(plan, item)]
    return max(parts, default=1.0)


def _parts(plan: ComparisonPlan, item: Evidence) -> list[tuple[Reason, Reason, float]]:
    """(when it holds, when it does not, its chance) for each part of the claim."""
    effect = item.bounds(plan.primary)
    if item.success is None or effect is None:
        return []
    if plan.primary is Metric.SUCCESS:
        return [
            (
                Reason("gain-proven", f"at least {_points(effect.lower())} more are solved"),
                Reason(
                    "gain-not-proven",
                    f"the lower bound of the difference is {_points(effect.lower())}, not above 0",
                ),
                effect.p_above(0.0),
            )
        ]
    margin = plan.claim.margin
    excluded = f"only a loss of more than {_points(max(0.0, -item.success.lower()))} is excluded"
    ratio = f"the upper bound of the {plan.primary} per solved task is {_factor(effect.upper())}"
    return [
        (
            Reason("not-worse-proven", f"{excluded}, and {_points(margin)} are allowed"),
            Reason("loss-not-excluded", f"{excluded}, and {_points(margin)} is the margin"),
            item.success.p_above(-margin),
        ),
        (
            Reason("gain-proven", f"{ratio}, and the target is {plan.target:g}"),
            Reason("gain-not-proven", f"{ratio}, and the target is {plan.target:g}"),
            effect.p_below(math.log(plan.target)),
        ),
    ]


def _bounds_say(
    plan: ComparisonPlan, item: Evidence, level: float
) -> tuple[list[Reason], list[Reason]]:
    holds, fails = [], []
    for yes, no, chance in _parts(plan, item):
        if chance <= level:
            holds.append(yes)
        else:
            fails.append(no)
    return holds, fails


def _losses(plan: ComparisonPlan, item: Evidence, band: NoiseBand) -> list[Reason]:
    found = []
    if item.success is not None and item.success.p_below(0.0) <= ALPHA:
        text = f"at least {_points(-item.success.upper())} fewer are solved"
        found.append(Reason("loss-proven", text))
    if plan.primary is not Metric.SUCCESS and _is_dearer(item, plan.primary, band):
        text = f"{plan.primary} per solved task are proven to be higher"
        found.append(Reason("cost-proven-higher", text))
    return found


def _side_effects(plan: ComparisonPlan, item: Evidence, band: NoiseBand) -> list[Reason]:
    return [
        Reason("other-cost-higher", f"{metric} per solved task are proven to be higher")
        for metric in RATIOS
        if metric is not plan.primary and _is_dearer(item, metric, band)
    ]


def _is_dearer(item: Evidence, metric: Metric, band: NoiseBand) -> bool:
    effect, width = item.bounds(metric), _width(band, metric)
    if effect is None or width is None:
        return False
    return effect.p_above(0.0) <= ALPHA and effect.estimate > width


def _gain(metric: Metric, effect: Bounds) -> float:
    return effect.estimate if metric is Metric.SUCCESS else -effect.estimate


def _width(band: NoiseBand, metric: Metric) -> float | None:
    """The band on the scale of the bounds: a share, or the logarithm of a factor."""
    if metric is Metric.SUCCESS:
        return band.success
    factor = band.ratios.get(metric)
    return None if factor is None else math.log(factor)


def _reason(problem: Problem) -> Reason:
    return Reason(problem.code, problem.message)


def _points(share: float) -> str:
    return "an unknown number of points" if math.isinf(share) else f"{100 * share:.1f} points"


def _factor(logarithm: float) -> str:
    return "not known" if math.isinf(logarithm) else f"{math.exp(logarithm):.3f}"
