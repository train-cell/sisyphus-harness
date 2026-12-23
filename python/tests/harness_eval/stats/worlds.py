"""Worlds for `error_rates.py` whose true cost per solved task is known without a simulation."""

from __future__ import annotations

import math
from dataclasses import dataclass, replace
from itertools import product
from statistics import NormalDist

from harness_eval.stats import Metric
from tests.harness_eval.stats.synthetic import SAME, Truth, World

MARGIN = 0.10
_normal = NormalDist().cdf


@dataclass(frozen=True)
class Scene:
    """A truth, and the claim that is tested on it: `metric` is success with the threshold
    `above`, or the tokens per solved task with the threshold `target`."""

    truth: Truth
    world: World
    metric: Metric
    above: float = 0.0
    target: float = 1.0
    plan_limit: float = 4.0


def spent_and_solved(truth: Truth, world: World) -> tuple[float, float]:
    """The mean of one attempt in units of the typical value, and the chance that it solves."""
    taste = 0.0 if truth == SAME else world.taste
    spread = math.hypot(world.noise * truth.louder, taste)
    spent = in_time = 0.0
    kinds = product(
        ((1 - truth.blown, 1.0), (truth.blown, truth.blow)),
        ((1 - truth.loops, 1.0), (truth.loops, truth.loop)),
    )
    for (family_share, blow), (attempt_share, loop) in kinds:
        share, middle = family_share * attempt_share, math.log(truth.ratio * blow * loop)
        cost, below = _stopped(middle, spread, world.limit)
        spent += share * cost
        in_time += share * below
    keeps = max(0.0, 1 - truth.loss / world.success) * (1 - truth.broken)
    return spent, world.success * keeps * in_time


def _stopped(middle: float, spread: float, limit: float | None) -> tuple[float, float]:
    """The mean of a value whose logarithm is normal and that is stopped at the limit, and the
    chance to stay below the limit."""
    usual = math.exp(middle + spread**2 / 2)
    if limit is None:
        return usual, 1.0
    top = (math.log(limit) - middle) / spread
    return usual * _normal(top - spread) + limit * _normal(-top), _normal(top)


def true_ratio(truth: Truth, world: World) -> float:
    """What the candidate spends per solved task, divided by what the baseline does."""
    (ours, solved), (theirs, their_solved) = (spent_and_solved(one, world) for one in (truth, SAME))
    return (ours / solved) / (theirs / their_solved)


def with_true_ratio(truth: Truth, world: World, target: float) -> Truth:
    """The same truth with the usual cost of an attempt chosen so that the total per solved task is
    exactly at the target."""
    low, high = -6.0, 6.0
    for _ in range(80):
        middle = (low + high) / 2
        if true_ratio(replace(truth, ratio=math.exp(middle)), world) < target:
            low = middle
        else:
            high = middle
    return replace(truth, ratio=math.exp(high))


CANDIDATES = {
    "equal arms": Truth(),
    "a noisier candidate": Truth(louder=2.0),
    "5% of its attempts at 10 times": Truth(loops=0.05, loop=10),
    "2% of its attempts at 30 times": Truth(loops=0.02, loop=30),
    "5% of the families at 20 times": Truth(blown=0.05, blow=20),
    "2% of the families at 100 times": Truth(blown=0.02, blow=100),
    "5 points fewer solved": Truth(loss=0.05),
    "9 points fewer solved": Truth(loss=0.09),
}


def false_scenes(success: float) -> dict[str, Scene]:
    """Truths on the edge of a claim. A sound bound claims it in at most 5% of the experiments.

    `open` means that nobody stops an attempt at the limit. That is outside of what the claim
    promises, and the rate shows what the limit is worth.
    """
    stopped = World(success=success, limit=4.0)
    found = {}
    for name, truth in CANDIDATES.items():
        true = with_true_ratio(truth, stopped, 1.0)
        found[f"cheaper: {name}"] = Scene(true, stopped, Metric.TOKENS)
    for name in ("equal arms", "2% of the families at 100 times"):
        world = replace(stopped, limit=2.0)
        true = with_true_ratio(CANDIDATES[name], world, 1.0)
        found[f"cheaper, limit 2: {name}"] = Scene(true, world, Metric.TOKENS, plan_limit=2.0)
    true = with_true_ratio(CANDIDATES["equal arms"], stopped, 0.85)
    found["15% cheaper: equal arms at 0.85"] = Scene(true, stopped, Metric.TOKENS, target=0.85)
    lost = {
        "not worse: 10 points lost evenly": Truth(loss=MARGIN),
        "not worse: 10 points lost in whole families": Truth(broken=MARGIN / success),
    }
    for name, truth in lost.items():
        found[name] = Scene(truth, World(success=success), Metric.SUCCESS, above=-MARGIN)
    found["more solved: equal arms"] = Scene(SAME, World(success=success), Metric.SUCCESS)
    for name in (
        "2% of its attempts at 30 times",
        "5% of the families at 20 times",
        "2% of the families at 100 times",
    ):
        world = World(success=success)
        true = with_true_ratio(CANDIDATES[name], world, 1.0)
        found[f"open, cheaper: {name}"] = Scene(true, world, Metric.TOKENS)
    return found


def saving_of(success: float, target: float) -> tuple[Truth, World]:
    """A true saving with the same quality, in total per solved task."""
    world = World(success=success, limit=4.0)
    return with_true_ratio(Truth(), world, target), world
