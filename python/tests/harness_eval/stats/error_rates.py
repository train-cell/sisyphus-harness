"""How often the statistics claim something that is not true, and how often they find the truth.

    python -m tests.harness_eval.stats.error_rates --part false --experiments 1000 --processes 4

- `false`: the truth lies exactly on the edge of the claim, where a sound bound is wrong in at most
  5% of the experiments. For cost that is the total per solved task, so a rare loop and a rare
  expensive family are already inside it.
- `usual`: the same for the ordinary bounds, on the same data. They break the promise.
- `power`: a true saving with equal quality, through the whole evaluation.
- `verdicts`: whole verdicts on truths that are no gain.
- `band`: how often a third run of the baseline differs from it by more than the noise band.
- `exact`: the worst case as a sum over every outcome, without a simulation.

The tables in `bounds.py` and in the trace of M0.6 come from here. It takes many minutes, so the
tests run only a small part.
"""

from __future__ import annotations

import argparse
import math
import random
import sys
from collections.abc import Callable, Mapping, Sequence
from multiprocessing import Pool

from harness_eval.stats import Metric, evaluate
from harness_eval.stats.bounds import Side, difference, saving
from harness_eval.stats.distributions import normal_quantile
from harness_eval.stats.effects import compare
from harness_eval.stats.rows import read_rows
from tests.harness_eval.stats.exact import LEVEL, search, whole_losses
from tests.harness_eval.stats.synthetic import SAME, Truth, World, plan_for, rows_of
from tests.harness_eval.stats.worlds import MARGIN, Scene, false_scenes, saving_of

FAMILIES = (30, 45, 60, 80, 125)
REPETITIONS = (3, 5)
SUCCESS = (0.95, 0.80)
METHODS = ("ours", "student", "normal")
SEED = "error-rates"
SAVINGS = {"15% cheaper": 0.85, "30% cheaper": 0.70}


def claims(scene: Scene, shape: Sequence[int], repetitions: int, rng: random.Random) -> set[str]:
    """The methods that make the claim in one simulated experiment, with the code of a real one."""
    rows = rows_of(rng, shape, {"ours": SAME, "lean": scene.truth}, scene.world, repetitions)
    plan = plan_for(shape, noise=(), repetitions=repetitions, limit=scene.plan_limit)
    bounds = compare(read_rows(rows, plan), "ours", "lean").bounds(scene.metric)
    is_success = scene.metric is Metric.SUCCESS
    side = None if bounds is None else bounds.low if is_success else bounds.high
    if side is None:
        return set()
    threshold = scene.above if is_success else -math.log(scene.target)
    usual = Side(side.families, difference if is_success else saving, None)
    found = set()
    if usual.p_above(threshold) <= LEVEL:
        found.add("student")
        if side.p_above(threshold) <= LEVEL:  # it is never narrower than the usual bound
            found.add("ours")
    if usual.estimate - normal_quantile(1 - LEVEL) * usual._spread > threshold:
        found.add("normal")
    return found


def false_rates(
    scene: Scene, shape: Sequence[int], repetitions: int, experiments: int, seed: str
) -> dict[str, float]:
    """The share of experiments in which each method makes the claim."""
    rng = random.Random(f"{seed}:{scene}:{tuple(shape)}:{repetitions}")
    counts = dict.fromkeys(METHODS, 0)
    for _ in range(experiments):
        for name in claims(scene, shape, repetitions, rng):
            counts[name] += 1
    return {name: count / experiments for name, count in counts.items()}


def verdict_rates(
    truth: Truth,
    world: World,
    shape: Sequence[int],
    repetitions: int,
    experiments: int,
    seed: str,
) -> dict[str, float]:
    """The share of each verdict of the whole evaluation with its noise band, and of each part of
    the claim that is proven."""
    rng = random.Random(f"{seed}:{truth}:{world}:{tuple(shape)}:{repetitions}")
    names = ("better", "worse", "undecided", "not-worse-proven", "gain-proven")
    counts = dict.fromkeys(names, 0)
    arms = {"ours": SAME, "ours again": SAME, "lean": truth}
    plan = plan_for(shape, repetitions=repetitions, limit=world.limit or 4.0)
    for _ in range(experiments):
        found = evaluate(rows_of(rng, shape, arms, world, repetitions), plan).of("lean")
        for name in {found.verdict, *(reason.code for reason in found.reasons)}:
            if name in counts:
                counts[name] += 1
    return {name: count / experiments for name, count in counts.items()}


def band_misses(
    world: World, shape: Sequence[int], repetitions: int, experiments: int, seed: str
) -> dict[str, float]:
    """How often the band is narrower than the difference that a third run of the arm shows."""
    rng = random.Random(f"{seed}:{world}:{tuple(shape)}:{repetitions}")
    counts = {"success": 0, "tokens": 0}
    arms = {"ours": SAME, "ours again": SAME, "lean": SAME}
    plan = plan_for(shape, repetitions=repetitions)
    for _ in range(experiments):
        result = evaluate(rows_of(rng, shape, arms, world, repetitions), plan)
        lean, band = result.of("lean"), result.noise
        tokens = lean.ratios[Metric.TOKENS].per_solved
        width = band.ratios[Metric.TOKENS]
        if lean.success is None or tokens is None or band.success is None or width is None:
            continue
        counts["success"] += abs(lean.success.estimate) > band.success
        counts["tokens"] += max(tokens.estimate, 1 / tokens.estimate) > width
    return {name: count / experiments for name, count in counts.items()}


NO_GAIN: dict[str, Callable[[float], tuple[Truth, World]]] = {
    "equal arms": lambda success: saving_of(success, 1.0),
    "10 points lost in whole families, 40% cheaper": lambda success: (
        Truth(broken=MARGIN / success, ratio=0.6), World(success=success, limit=4.0)),
    "10 points lost evenly, 40% cheaper": lambda success: (
        Truth(loss=MARGIN, ratio=0.6), World(success=success, limit=4.0)),
    "2% of the families at 100 times": lambda success: _of_scene(
        false_scenes(success)["cheaper: 2% of the families at 100 times"]),
}  # fmt: skip
# The chances of the families follow a beta distribution. With a small spread most of them are near
# zero or one, so whole families are lost in every run of an arm.
BANDS: dict[str, Callable[[float], World]] = {
    "usual": lambda success: World(success=success, limit=4.0),
    "loud": lambda success: World(success=success, limit=4.0, noise=0.8),
    "many families never solved": lambda success: World(success=success, limit=4.0, spread=0.5),
    "families always or never solved": lambda success: World(
        success=success, limit=4.0, spread=0.05
    ),
}


def _of_scene(scene: Scene) -> tuple[Truth, World]:
    return scene.truth, scene.world


Job = tuple[str, str, float, int, int, int]


def _cell(job: Job) -> dict[str, float]:
    part, name, success, families, repetitions, experiments = job
    shape = (1,) * families
    if part in ("false", "usual"):
        scene = false_scenes(success)[name]
        found = false_rates(scene, shape, repetitions, experiments, SEED)
        return {"": found["ours"]} if part == "false" else {
            method: found[method] for method in METHODS[1:]}  # fmt: skip
    if part == "band":
        return band_misses(BANDS[name](success), shape, repetitions, experiments, SEED)
    truth, world = saving_of(success, SAVINGS[name]) if part == "power" else NO_GAIN[name](success)
    found = verdict_rates(truth, world, shape, repetitions, experiments, SEED)
    if part == "power":
        return {"better": found["better"], "gain proven": found["gain-proven"],
                "not worse proven": found["not-worse-proven"]}  # fmt: skip
    return {"better": found["better"], "worse": found["worse"]}


def _names(part: str) -> Sequence[str]:
    tables: Mapping[str, Mapping[str, object]] = {
        "false": false_scenes(0.95), "usual": false_scenes(0.95),
        "power": SAVINGS, "verdicts": NO_GAIN, "band": BANDS,
    }  # fmt: skip
    return tuple(tables[part])


def _table(part: str, experiments: int, pool: object) -> None:
    columns = [(families, times) for families in FAMILIES for times in REPETITIONS]
    for success in SUCCESS:
        head = "".join(f"{f'{families}x{times}':>7s}" for families, times in columns)
        print(f"\n{part}, {success:.0%} solved, in % of {experiments}\n{'':58s}{head}", flush=True)
        for name in _names(part):
            jobs = [(part, name, success, *column, experiments) for column in columns]
            cells = pool.map(_cell, jobs, 1)  # type: ignore[attr-defined]
            for key in cells[0]:
                values = "".join(f"{100 * cell[key]:7.1f}" for cell in cells)
                print(f"{f'{name} {key}'.strip():58s}{values}", flush=True)


def _exact(tries: int) -> None:
    print("\nexact, in %\nwhole losses and wins      ours  normal")
    for above, claim in ((0.0, "more solved"), (-MARGIN, "not worse")):
        for families in (5, 10, 14, 30, 45):
            ours, normal = whole_losses(families, above)
            print(f"{claim:14s} {families:4d}  {100 * ours:10.2f}{100 * normal:8.2f}", flush=True)
    print(f"\ncheaper, the worst of {tries} worlds of two kinds of families")
    for families in (5, 10, 20, 30, 45, 60):
        for limit in (4.0, 2.0):
            for target in (1.0, 0.85):
                rate, world = search(families, limit, target, tries, SEED)
                cell = f"{families:4d} limit {limit:g} target {target:g}"
                print(f"{cell:28s}{100 * rate:6.2f}  {world}", flush=True)


def main(arguments: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiments", type=int, default=1000)
    parser.add_argument("--processes", type=int, default=4)
    parts = ("false", "usual", "power", "verdicts", "band", "exact")
    parser.add_argument("--part", choices=parts, default="false")
    options = parser.parse_args(arguments)
    if options.part == "exact":
        _exact(options.experiments)
        return 0
    with Pool(options.processes) as pool:
        _table(options.part, options.experiments, pool)
    return 0


if __name__ == "__main__":
    sys.exit(main())
