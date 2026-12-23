"""Synthetic attempts whose truth is known. The tests and `error_rates.py` share them."""

from __future__ import annotations

import math
import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace

from harness_eval.stats import AttemptRow, Claim, ComparisonPlan, Metric

SUITE = "5" * 64
OTHER_SUITE = "7" * 64
GREEK = ("λίστα", "μνήμη", "τιμολόγιο", "αναζήτηση")


def sizes(families: int, pattern: Sequence[int] = (1, 2, 3)) -> tuple[int, ...]:
    """Families of one to three tasks, unequal like the real ones."""
    return tuple(pattern[index % len(pattern)] for index in range(families))


# The open suite of M0.5: 36 tasks in 30 families, 24 of one task and 6 of two.
OPEN_SUITE = (1,) * 24 + (2,) * 6


def tasks_of(shape: Sequence[int]) -> tuple[tuple[str, str], ...]:
    """(task, family) for a shape, with Greek and English names."""
    found = []
    for number, size in enumerate(shape):
        word = GREEK[number % len(GREEK)] if number % 2 else "retry-limit"
        found += [(f"{word}-{number}-{part}", f"{word}-{number}") for part in range(size)]
    return tuple(found)


@dataclass(frozen=True)
class Truth:
    """What is true of a candidate compared with the baseline.

    `loss` lowers the chance of success in every family; `broken` is the share of families that
    the candidate never solves; `ratio` multiplies its cost, and in a `blown` share of the families
    it costs `blow` times as much on top.
    """

    loss: float = 0.0
    broken: float = 0.0
    ratio: float = 1.0
    blown: float = 0.0
    blow: float = 1.0


SAME = Truth()


@dataclass(frozen=True)
class World:
    """How the tasks and the noise look. `success` is the mean chance of the baseline, families
    differ from each other with `spread`; `noise` is the standard deviation of the logarithm of the
    tokens of one attempt, `taste` that of the family-wise ratio between two arms."""

    success: float = 0.95
    spread: float = 4.0
    noise: float = 0.35
    taste: float = 0.15


def rows_of(
    rng: random.Random,
    shape: Sequence[int],
    arms: Mapping[str, Truth],
    world: World | None = None,
    repetitions: int = 3,
) -> list[AttemptRow]:
    """Every attempt of every arm. The first arm is the baseline."""
    world = world or World()
    rows: list[AttemptRow] = []
    numbers = dict.fromkeys(arms, 0)
    chance: dict[str, float] = {}
    wins: dict[tuple[str, str], float] = {}
    cost: dict[tuple[str, str], float] = {}
    for task, family in tasks_of(shape):
        if family not in chance:
            chance[family] = _chance(rng, world)
            for arm, truth in arms.items():
                is_broken = rng.random() < truth.broken
                keep = max(0.0, 1 - truth.loss / world.success)
                wins[arm, family] = 0.0 if is_broken else chance[family] * keep
                taste = 0.0 if truth == SAME else rng.gauss(0, world.taste)
                blown = truth.blow if rng.random() < truth.blown else 1.0
                cost[arm, family] = math.log(truth.ratio * blown) + taste
        size = math.exp(rng.gauss(10, 1))
        for repetition in range(repetitions):
            for arm in arms:
                numbers[arm] += 1
                tokens = size * math.exp(cost[arm, family] + rng.gauss(0, world.noise))
                rows.append(
                    row(
                        task,
                        family,
                        arm,
                        repetition,
                        attempt=numbers[arm],
                        solved=rng.random() < wins[arm, family],
                        tokens=round(tokens) + 1,
                    )
                )
    return rows


def _chance(rng: random.Random, world: World) -> float:
    if world.spread == 0:
        return world.success
    return rng.betavariate(world.success * world.spread, (1 - world.success) * world.spread)


def row(
    task: str,
    family: str,
    arm: str,
    repetition: int,
    *,
    attempt: int,
    solved: bool = True,
    tokens: int | None = 1000,
) -> AttemptRow:
    """One attempt. Cost and time follow the tokens, so that all three metrics have values."""
    return AttemptRow(
        task=task,
        family=family,
        repetition=repetition,
        attempt=attempt,
        arm=arm,
        outcome="solved" if solved else "failed",
        cost_usd=None if tokens is None else tokens * 3e-6,
        tokens=tokens,
        time_ms=None if tokens is None else tokens // 10 + 1,
        suite_sha256=SUITE,
        isolation="macos-sandbox-exec",
    )


def fixed_rows(
    shape: Sequence[int],
    arms: Mapping[str, tuple[float, float]],
    repetitions: int = 3,
) -> list[AttemptRow]:
    """Rows without chance: each arm solves the first `share` of the tasks in every repetition and
    uses `factor` times the tokens of the task."""
    rows = []
    tasks = tasks_of(shape)
    for arm, (share, factor) in arms.items():
        number = 0
        for index, (task, family) in enumerate(tasks):
            for repetition in range(repetitions):
                number += 1
                rows.append(
                    row(
                        task,
                        family,
                        arm,
                        repetition,
                        attempt=number,
                        solved=index < round(share * len(tasks)),
                        tokens=round(1000 * (index + 1) * factor),
                    )
                )
    return rows


def plan_for(
    shape: Sequence[int],
    candidates: Sequence[str] = ("lean",),
    *,
    claim: Claim = Claim.PROMOTION,
    primary: Metric = Metric.TOKENS,
    noise: tuple[tuple[str, str], ...] = (("ours", "ours again"),),
    repetitions: int = 3,
    target: float = 1.0,
    looks: int = 1,
    suites: tuple[str, ...] = (SUITE,),
) -> ComparisonPlan:
    return ComparisonPlan(
        claim=claim,
        primary=primary,
        baseline="ours",
        candidates=tuple(candidates),
        noise=noise,
        tasks=tuple(task for task, _ in tasks_of(shape)),
        repetitions=repetitions,
        suites=suites,
        target=target,
        looks=looks,
    )


def change(
    rows: Iterable[AttemptRow], picked: Mapping[str, object], **fields: object
) -> list[AttemptRow]:
    """The rows, with `fields` replaced in every row that has the `picked` values."""
    found = []
    hits = 0
    for item in rows:
        is_hit = all(getattr(item, name) == value for name, value in picked.items())
        hits += is_hit
        found.append(replace(item, **fields) if is_hit else item)  # type: ignore[arg-type]
    if not hits:
        raise AssertionError(f"no row has {dict(picked)}")
    return found
