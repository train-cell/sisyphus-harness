"""The one place where a verdict is made (plan §1.2, §4 rule 5, §10.3, §11.4, H11, D17).

*Better* needs all of this:
- no problem in the rows, whole suites, a noise band, and an alternating order in one run;
- at least as many pairs as the claim needs, in at least five families;
- for cost, tokens or time: a loss of success beyond the margin excluded, the upper bound of the
  total per solved task below the target, and both the plain totals per solved task and those in
  today's units at or below it too;
- for success: the lower bound of the difference above zero, and the same conditions for cost and
  tokens with what the plan allows them to grow. For tokens and time instead, when the plan says
  that money is unknown;
- an estimate outside the noise band, no protected task lost, no loss that hides behind incidents,
  and no price in money that only one of the two arms has;
- all of it at the level that is left after Holm and after the declared number of looks.

*Worse* needs rows without a problem and a loss of success that the bound supports, or a primary
ratio whose lower bound is above one, outside the band, from an alternating order and with a price
in money for both arms or for none. The band does not excuse a loss of success, the margin does not
either, and no correction applies: it would only make a loss easier to hide. A proven loss decides
before every gain.

*Undecided* is everything else. It is not a pass.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

from harness_protocol.eval_generated import Verdict

from harness_eval.stats.bounds import MIN_FAMILIES, Bounds
from harness_eval.stats.effects import Evidence
from harness_eval.stats.plan import ALPHA, RATIOS, ComparisonPlan, Metric
from harness_eval.stats.result import Decision, NoiseBand, Problem, Reason

UNKNOWN = "ERR_STATS_UNKNOWN_VALUE"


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
    found = [_reason(problem) for problem in (*item.problems, *item.order)]
    if not plan.is_complete:
        text = f"{len(plan.left_out)} tasks are left out, and a part of a suite proves no claim"
        found.append(Reason("part-of-suite", text))
    found += _sample(plan, item)
    for metric, target in plan.judged.items():
        found += _ratio_against(item, metric, target)
    found += _one_price(item)
    found += _noise(plan, item, band)
    if item.protected_lost:
        text = (
            "protected tasks are solved less often than before, or an incident of ours leaves it "
            f"open: {', '.join(item.protected_lost)}"
        )
        found.append(Reason("protected-lost", text))
    if item.p_suspected() <= ALPHA:
        text = "fewer are solved if the incidents of the candidate were its own failures"
        found.append(Reason("loss-behind-incidents", text))
    return found


def _sample(plan: ComparisonPlan, item: Evidence) -> list[Reason]:
    found = []
    if item.families < MIN_FAMILIES:
        text = f"{item.families} families have no sound bound, {MIN_FAMILIES} are the least"
        found.append(Reason("few-families", text))
    if item.pairs < plan.claim.pairs:
        text = (
            f"{item.pairs:,} pairs (runs of a task with both arms), and the claim "
            f"{plan.claim.label!r} needs {plan.claim.pairs:,}"
        )
        found.append(Reason("sample-too-small", text))
    return found


def _ratio_against(item: Evidence, metric: Metric, target: float) -> list[Reason]:
    ratio = item.ratios.get(metric)
    if ratio is None:
        return []
    found = [_reason(ratio.problem)] if ratio.problem else []
    if ratio.totals is not None and ratio.totals > target:
        text = (
            f"all attempts together cost {ratio.totals:.3f} times as much {metric} per solved "
            f"task, and {target:g} is allowed"
        )
        found.append(Reason("totals-disagree", text))
    if ratio.per_solved is not None and ratio.today is None:
        text = f"nothing of today confirms the typical {metric} of the plan"
        found.append(Reason("todays-units-unknown", text))
    elif ratio.today is not None and ratio.today > target:
        text = (
            f"in units of what the second run of the baseline needed today, it is "
            f"{ratio.today:.3f} times as much {metric} per solved task, and {target:g} is allowed"
        )
        found.append(Reason("todays-units-disagree", text))
    return found


def _one_price(item: Evidence) -> list[Reason]:
    """An arm with a price and one without cannot be compared in money, and their tokens are not
    worth the same."""
    cost = item.ratios.get(Metric.COST)
    if cost is None or cost.problem is None or cost.problem.code != UNKNOWN:
        return []
    without = {place.arm for place in cost.problem.places}
    if len(without) > 1:
        return []
    text = f"the cost in money is unknown for {without.pop()!r} and known for the other arm"
    return [Reason("price-known-for-one-arm", text)]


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
    """(when it holds, when it does not, its chance) for each part of the claim. One part that
    cannot be computed leaves the claim without any."""
    ratios = {metric: item.bounds(metric) for metric in plan.judged}
    if item.success is None or None in ratios.values():
        return []
    if plan.primary is Metric.SUCCESS:
        parts = [_more_solved(item.success)]
    else:
        parts = [_not_worse(plan, item.success)]
    for metric, target in plan.judged.items():
        effect = ratios[metric]
        assert effect is not None
        name = "gain" if metric is plan.primary else "price"
        text = (
            f"the upper bound of the {metric} per solved task is {_factor(effect.upper())}, "
            f"and {target:g} is allowed"
        )
        chance = effect.p_below(math.log(target))
        parts.append((Reason(f"{name}-proven", text), Reason(f"{name}-not-proven", text), chance))
    return parts


def _more_solved(success: Bounds) -> tuple[Reason, Reason, float]:
    lower = _points(success.lower())
    return (
        Reason("gain-proven", f"at least {lower} more are solved"),
        Reason("gain-not-proven", f"the lower bound of the difference is {lower}, not above 0"),
        success.p_above(0.0),
    )


def _not_worse(plan: ComparisonPlan, success: Bounds) -> tuple[Reason, Reason, float]:
    margin = plan.claim.margin
    excluded = f"a loss of more than {_points(max(0.0, -success.lower()))} is excluded"
    needed = plan.claim.families_at_least(ALPHA / plan.looks)
    return (
        Reason("not-worse-proven", f"{excluded}, and {_points(margin)} are allowed"),
        Reason(
            "loss-not-excluded",
            f"only {excluded}, and {_points(margin)} is the margin; "
            f"that needs at least {needed} families, and more when some are lost",
        ),
        success.p_above(-margin),
    )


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
        text = f"{plan.primary}: it is proven that a solved task takes more"
        found.append(Reason("cost-proven-higher", text))
    return found


def _side_effects(plan: ComparisonPlan, item: Evidence, band: NoiseBand) -> list[Reason]:
    """What the reader must know and what does not decide: a cost that is unknown or higher, and
    attempts that count as the limit only."""
    found = []
    for metric in RATIOS:
        ratio = item.ratios.get(metric)
        if ratio is not None and ratio.above_limit is not None:
            found.append(_reason(ratio.above_limit))
        if metric in plan.judged:
            continue
        is_declared = plan.money_unknown and metric is Metric.COST  # then a remark says it
        if ratio is not None and ratio.problem is not None and not is_declared:
            if ratio.problem.code == UNKNOWN:
                found.append(_reason(ratio.problem))
        if _is_dearer(item, metric, band):
            text = f"{metric}: it is proven that a solved task takes more"
            found.append(Reason("other-cost-higher", text))
    return found


def _is_dearer(item: Evidence, metric: Metric, band: NoiseBand) -> bool:
    effect, width = item.bounds(metric), _width(band, metric)
    if effect is None or width is None or item.order or _one_price(item):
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
