"""The largest rate of false claims, as sums over every outcome. Nothing here is simulated."""

from __future__ import annotations

import math
import random
from collections.abc import Sequence
from dataclasses import dataclass

from harness_eval.stats.bounds import Family, Side, difference, saving
from harness_eval.stats.distributions import normal_quantile

LEVEL = 0.05
# Outcomes with a smaller chance are counted as claimed instead of being computed.
_RARE = 1e-7


def whole_losses(families: int, above: float) -> tuple[float, float]:
    """The worst world of families that are lost, equal or won, with a true difference exactly at
    `above`. Our rate, and that of the normal approximation."""
    ours, normal = [], []
    for lost in range(families + 1):
        for won in range(families + 1 - lost):
            values = [-1.0] * lost + [0.0] * (families - lost - won) + [1.0] * won
            side = Side([(value,) for value in values], difference, (-1.0,))
            if side.p_above(above) <= LEVEL:
                ours.append((lost, won))
            mean = (won - lost) / families
            spread = math.sqrt(max(0.0, (won + lost) / families - mean**2) / (families - 1))
            if mean - normal_quantile(1 - LEVEL) * spread > above:
                normal.append((lost, won))
    return _largest(ours, families, above), _largest(normal, families, above)


def _largest(claimed: Sequence[tuple[int, int]], families: int, above: float) -> float:
    """The largest chance of the claimed outcomes, over the share of families that differ."""
    worst = 0.0
    for step in range(41):
        lose = -above + (0.5 + above / 2) * step / 40
        win = max(0.0, lose + above)
        same = max(0.0, 1 - lose - win)
        chance = math.fsum(
            math.comb(families, lost)
            * math.comb(families - lost, won)
            * lose**lost
            * win**won
            * same ** (families - lost - won)
            for lost, won in claimed
        )
        worst = max(worst, chance)
    return worst


@dataclass(frozen=True)
class TwoKinds:
    """A world of two kinds of families; a `share` of them is `other`. A family is what the
    candidate spent and solved, and what the baseline spent and solved."""

    usual: Family
    other: Family
    share: float


def on_the_edge(usual: Family, other: Family, target: float) -> list[TwoKinds]:
    """The shares with which the true total per solved task is exactly at the target."""
    (a, b, c, d), steps = usual, [y - x for x, y in zip(usual, other, strict=True)]
    square = steps[0] * steps[3] - target * steps[2] * steps[1]
    linear = steps[0] * d + a * steps[3] - target * (steps[2] * b + c * steps[1])
    constant = a * d - target * c * b
    if abs(square) < 1e-12:
        roots = [-constant / linear] if abs(linear) > 1e-12 else []
    else:
        under = linear**2 - 4 * square * constant
        signs = (-1, 1) if under >= 0 else ()
        roots = [(-linear + sign * math.sqrt(under)) / (2 * square) for sign in signs]
    return [TwoKinds(usual, other, root) for root in roots if 0 < root < 1]


def false_savings(world: TwoKinds, families: int, limit: float, target: float) -> float:
    """The chance that a total below the target is claimed."""
    rate = 0.0
    for count in range(families + 1):
        chance = (
            math.comb(families, count)
            * world.share**count
            * (1 - world.share) ** (families - count)
        )
        if chance < _RARE or _is_claimed(world, count, families, limit, target):
            rate += chance
    return rate


def _is_claimed(world: TwoKinds, count: int, families: int, limit: float, target: float) -> bool:
    seen = [world.other] * count + [world.usual] * (families - count)
    threshold = -math.log(target)
    if Side(seen, saving, None).p_above(threshold) > LEVEL:
        return False
    return Side(seen, saving, (limit, 0.0, 0.0, 1.0)).p_above(threshold) <= LEVEL


def search(
    families: int, limit: float, target: float, tries: int, seed: str
) -> tuple[float, TwoKinds | None]:
    """The worst of many random worlds. The extremes are drawn often, because they are the worst.
    Nobody works for nothing: without any cost there is no ratio, and nothing is claimed."""
    rng = random.Random(f"{seed}:{families}:{limit}:{target}")

    def family() -> Family:
        spent, other = (rng.choice((0.05, limit, rng.uniform(0.05, limit))) for _ in range(2))
        solved, other_solved = (rng.choice((0.0, 1.0, 1.0, rng.random())) for _ in range(2))
        return (spent, solved, other, other_solved)

    worst: tuple[float, TwoKinds | None] = (0.0, None)
    for _ in range(tries):
        for world in on_the_edge(family(), family(), target):
            rate = false_savings(world, families, limit, target)
            worst = max(worst, (rate, world), key=lambda found: found[0])
    return worst
