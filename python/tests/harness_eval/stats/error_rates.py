"""How often the statistics claim something that is not true, on suites of the real shape.

    python -m tests.harness_eval.stats.error_rates --experiments 1000 --processes 4

Each cell simulates experiments whose truth lies exactly on the limit of the claim, where a sound
bound is wrong in at most 5% of them. Next to our bound stand the usual ones on the same data: the
normal approximation, Student t, and a plain cluster bootstrap. It takes many minutes, so the tests
run only a small part of it.
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache
from multiprocessing import Pool

from harness_eval.stats import Metric, evaluate
from harness_eval.stats.bounds import Bounds, FamilySum
from harness_eval.stats.distributions import normal_quantile, student_t_quantile
from harness_eval.stats.effects import compare
from harness_eval.stats.rows import read_rows
from tests.harness_eval.stats.synthetic import (
    OPEN_SUITE,
    SAME,
    Truth,
    World,
    plan_for,
    rows_of,
    sizes,
)

LEVEL = 0.05
MARGIN = 0.10
PLAIN_DRAWS = 999
SHAPES: dict[str, tuple[int, ...]] = {
    "5": sizes(5),
    "10": sizes(10),
    "14": sizes(14),
    "18, 36 tasks": sizes(18),
    "30, open suite": OPEN_SUITE,
    "36": sizes(36),
    "125": sizes(125),
}
NEAR_HALF, NEAR_ALL = World(success=0.5), World(success=0.95)


@dataclass(frozen=True)
class Scene:
    """A truth and the claim that is tested on it: success above `limit`, or a ratio per solved
    task below one."""

    name: str
    truth: Truth
    world: World
    metric: Metric
    limit: float = 0.0
    is_power: bool = False


def _scenes() -> list[Scene]:
    found = []
    for world in (NEAR_HALF, NEAR_ALL):
        near = f"{world.success:.0%} solved"
        broken = MARGIN / world.success
        loud = replace(world, noise=1.0, taste=0.6)
        success, tokens = Metric.SUCCESS, Metric.TOKENS
        found += [
            Scene(f"{near}: equal arms, claim more solved", SAME, world, success),
            Scene(f"{near}: 10 points lost evenly, claim not worse", Truth(loss=0.10), world,
                  success, -MARGIN),
            Scene(f"{near}: 10 points lost in whole families, claim not worse",
                  Truth(broken=broken), world, success, -MARGIN),
            Scene(f"{near}: 12 points lost evenly, claim not worse", Truth(loss=0.12), world,
                  success, -MARGIN),
            Scene(f"{near}: equal arms, claim cheaper", SAME, world, tokens),
            # Not SAME, so that the families differ in their ratio although it is one on average.
            Scene(f"{near}: equal arms with loud noise, claim cheaper", Truth(blow=1.01), loud,
                  tokens),
            Scene(f"{near}: 10% of the families cost 5 times as much, claim cheaper",
                  Truth(ratio=5**-0.1, blown=0.1, blow=5), world, tokens),
            Scene(f"{near}: 5% of the families cost 20 times as much, claim cheaper",
                  Truth(ratio=20**-0.05, blown=0.05, blow=20), world, tokens),
            Scene(f"{near}: equal arms, not worse is TRUE", SAME, world, success, -MARGIN, True),
            Scene(f"{near}: 15% cheaper is TRUE", Truth(ratio=0.85), world, tokens, 0.0, True),
            Scene(f"{near}: 30% cheaper is TRUE", Truth(ratio=0.70), world, tokens, 0.0, True),
        ]  # fmt: skip
    return found


SCENES = {scene.name: scene for scene in _scenes()}


def bounds_of(scene: Scene, shape: Sequence[int], rng: random.Random) -> Bounds | None:
    """One simulated experiment, through the same code as a real one."""
    rows = rows_of(rng, shape, {"ours": SAME, "lean": scene.truth}, scene.world)
    table = read_rows(rows, plan_for(shape, noise=()))
    return compare(table, "ours", "lean").bounds(scene.metric)


def claims(scene: Scene, bounds: Bounds | None, usual: bool = True) -> dict[str, bool]:
    """Which method makes the claim. Without any success of an arm nothing can be claimed."""
    if bounds is None or bounds.low is None or bounds.high is None:
        return {}
    is_success = scene.metric is Metric.SUCCESS
    side = bounds.low if is_success else bounds.high
    lower = _usual_lower_bounds(side.families, side.estimate) if usual else {}
    mine = bounds.p_above(scene.limit) if is_success else bounds.p_below(scene.limit)
    limit = scene.limit if is_success else -scene.limit
    return {"ours": mine <= LEVEL, **{name: value > limit for name, value in lower.items()}}


def _usual_lower_bounds(families: Sequence[FamilySum], estimate: float) -> dict[str, float]:
    count = len(families)
    tasks = math.fsum(f.tasks for f in families)
    total, ours, theirs = (
        math.fsum(getattr(f, name) for f in families) for name in ("total", "candidate", "baseline")
    )
    influence = [
        (f.total - total / tasks * f.tasks) / tasks
        - (f.candidate / ours - f.tasks / tasks)
        + (f.baseline / theirs - f.tasks / tasks)
        for f in families
    ]
    spread = math.sqrt(count / (count - 1) * math.fsum(value**2 for value in influence))
    columns = [
        [float(f.tasks) for f in families],
        [f.total for f in families],
        [f.candidate for f in families],
        [f.baseline for f in families],
    ]
    drawn = []
    for picks in _resamples(count):
        size, effect, mine, other = (math.sumprod(picks, column) for column in columns)
        is_open = mine <= 0 or other <= 0
        drawn.append(-math.inf if is_open else effect / size - math.log(mine / other))
    return {
        "normal": estimate - normal_quantile(1 - LEVEL) * spread,
        "student": estimate - student_t_quantile(1 - LEVEL, count - 1) * spread,
        "bootstrap": sorted(drawn)[round(LEVEL * (PLAIN_DRAWS + 1)) - 1],
    }


@lru_cache(maxsize=8)
def _resamples(count: int) -> list[list[float]]:
    rng = random.Random(count)
    found = []
    for _ in range(PLAIN_DRAWS):
        picks = [0.0] * count
        for _ in range(count):
            picks[rng.randrange(count)] += 1
        found.append(picks)
    return found


def rates(
    scene: Scene, shape: Sequence[int], experiments: int, seed: str, *, usual: bool = True
) -> dict[str, float]:
    """The share of experiments in which each method makes the claim. `usual` adds the others."""
    rng = random.Random(f"{seed}:{scene.name}:{tuple(shape)}")
    counts = dict.fromkeys(("ours", *(("normal", "student", "bootstrap") if usual else ())), 0)
    for _ in range(experiments):
        for name, is_made in claims(scene, bounds_of(scene, shape, rng), usual).items():
            counts[name] += is_made
    return {name: count / experiments for name, count in counts.items()}


VERDICTS: dict[str, tuple[Truth, World]] = {
    "equal arms": (SAME, NEAR_ALL),
    "equal arms, half solved": (SAME, NEAR_HALF),
    "10 points lost in whole families, 40% cheaper": (
        Truth(broken=MARGIN / 0.95, ratio=0.6), NEAR_ALL),
    "10 points lost evenly at half solved, 40% cheaper": (Truth(loss=0.1, ratio=0.6), NEAR_HALF),
    "5% of the families cost 20 times as much": (
        Truth(ratio=20**-0.05, blown=0.05, blow=20), NEAR_ALL),
    "TRUE: 15% cheaper, equal quality": (Truth(ratio=0.85), NEAR_ALL),
    "TRUE: 15% cheaper, equal quality, half solved": (Truth(ratio=0.85), NEAR_HALF),
    "TRUE: 30% cheaper, equal quality": (Truth(ratio=0.70), NEAR_ALL),
}  # fmt: skip


def verdict_rates(name: str, shape: Sequence[int], experiments: int, seed: str) -> dict[str, float]:
    """The share of each verdict of the whole evaluation, with its noise band."""
    truth, world = VERDICTS[name]
    rng = random.Random(f"{seed}:{name}:{tuple(shape)}")
    counts = {"better": 0, "worse": 0, "undecided": 0}
    for _ in range(experiments):
        arms = {"ours": SAME, "ours again": SAME, "lean": truth}
        rows = rows_of(rng, shape, arms, world)
        counts[evaluate(rows, plan_for(shape)).of("lean").verdict] += 1
    return {verdict: count / experiments for verdict, count in counts.items()}


def worst_case(families: int, limit: float) -> tuple[float, float]:
    """The largest rate of false claims over every world of families that are lost, equal or won,
    with a true difference exactly at the limit. No simulation: every outcome with its chance.
    Returns our rate and that of the normal approximation."""
    ours, normal = [], []
    for lost in range(families + 1):
        for won in range(families + 1 - lost):
            values = [-1.0] * lost + [0.0] * (families - lost - won) + [1.0] * won
            found = Bounds.of([FamilySum(1, value, 1.0, 1.0) for value in values], -1.0)
            if found.p_above(limit) <= LEVEL:
                ours.append((lost, won))
            mean = (won - lost) / families
            spread = math.sqrt(max(0.0, (won + lost) / families - mean**2) / (families - 1))
            if mean - normal_quantile(1 - LEVEL) * spread > limit:
                normal.append((lost, won))
    return _largest(ours, families, limit), _largest(normal, families, limit)


def _largest(claimed: Sequence[tuple[int, int]], families: int, limit: float) -> float:
    """The largest chance of the claimed outcomes, over the share of families that differ."""
    worst = 0.0
    for step in range(41):
        lose = -limit + (0.5 + limit / 2) * step / 40
        win = max(0.0, lose + limit)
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


def _cell(job: tuple[str, str, str, int, str]) -> tuple[str, str, dict[str, float]]:
    kind, name, shape, experiments, seed = job
    if kind == "bounds":
        return name, shape, rates(SCENES[name], SHAPES[shape], experiments, seed)
    if kind == "exact":
        ours, normal = worst_case(int(shape), LIMITS[name])
        return name, shape, {"ours": ours, "normal": normal}
    return name, shape, verdict_rates(name, SHAPES[shape], experiments, seed)


LIMITS = {
    "worst case of whole wins and losses, claim more solved": 0.0,
    "worst case of whole wins and losses, claim not worse": -MARGIN,
}
PARTS: dict[str, tuple[Sequence[str], Sequence[str]]] = {
    "bounds": (tuple(SCENES), tuple(SHAPES)),
    "verdicts": (tuple(VERDICTS), ("30, open suite", "125")),
    "exact": (tuple(LIMITS), ("5", "10", "14", "30", "36", "125")),
}


def _show(title: str, columns: Sequence[str], write: Callable[[str], object]) -> None:
    write(f"\n{title}\n{'families':16s}" + "".join(f"{name:>11s}" for name in columns) + "\n")


def main(arguments: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiments", type=int, default=1000)
    parser.add_argument("--processes", type=int, default=4)
    parser.add_argument("--seed", default="error-rates")
    parser.add_argument("--part", choices=tuple(PARTS), default="bounds")
    options = parser.parse_args(arguments)
    names, shapes = PARTS[options.part]
    jobs = [
        (options.part, name, shape, options.experiments, options.seed)
        for name in names
        for shape in shapes
    ]
    shown = ""
    with Pool(options.processes) as pool:
        for name, shape, found in pool.imap(_cell, jobs):
            if name != shown:
                _show(name, list(found), sys.stdout.write)
                shown = name
            cells = "".join(f"{value:11.3f}" for value in found.values())
            sys.stdout.write(f"{shape:16s}{cells}\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
