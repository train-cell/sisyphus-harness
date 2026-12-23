"""The noise band: each declared arm against its own second run (plan §4 rule 5, §11.4).

The band is a second fence and not the proof. Two runs that are equal by luck give a band without a
width, most often where whole families are never solved. So a claim never rests on the band: it has
its own bound, and the band can only take a win away.
"""

from __future__ import annotations

import math
from collections.abc import Sequence

from harness_eval.stats.effects import Evidence, compare
from harness_eval.stats.plan import RATIOS, Metric
from harness_eval.stats.result import NoiseBand
from harness_eval.stats.rows import Table


def noise_band(table: Table) -> NoiseBand:
    """The widest band counts. The bound is the ordinary one: an arm cannot be worse than itself,
    so no unseen family is assumed. The verdict adds the band to a claim that has its own bound."""
    pairs = table.plan.noise
    evidence = [compare(table, first, again, same_arm=True) for first, again in pairs]
    problems = [problem for item in evidence for problem in (*item.problems, *item.order)]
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
