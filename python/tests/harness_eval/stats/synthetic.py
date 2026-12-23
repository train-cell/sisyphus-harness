"""Synthetic attempts whose truth is known. The tests and `error_rates.py` share them."""

from __future__ import annotations

import hashlib
import math
import random
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache

from harness_eval.stats import (
    AttemptRow,
    Claim,
    ComparisonPlan,
    Metric,
    Suite,
    TaskFacts,
    Typical,
)

SUITE = "5" * 64
OTHER_SUITE = "7" * 64
EARLIER_RUN = "e" * 64
GREEK = ("λίστα", "μνήμη", "τιμολόγιο", "αναζήτηση")


def run_named(name: str) -> str:
    """The digest that stands for the journal of a run."""
    return hashlib.sha256(name.encode()).hexdigest()


RUN = run_named("journal 1")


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


@lru_cache(maxsize=8192)
def tokens_of(index: int) -> int:
    """What the baseline typically spends on a task. The sizes of tasks differ by far."""
    return round(math.exp(random.Random(f"size:{index}").gauss(10, 1))) + 100


def cost_of(tokens: float) -> float:
    return tokens * 3e-6


def time_of(tokens: int) -> int:
    return tokens // 10 + 1


@dataclass(frozen=True)
class Truth:
    """What is true of a candidate compared with the baseline.

    `loss` lowers the chance of success in every family; `broken` is the share of families that
    the candidate never solves; `ratio` multiplies its cost, and in a `blown` share of the families
    it costs `blow` times as much on top. A `loops` share of its attempts costs `loop` times as
    much, and its noise is `louder` times that of the world.
    """

    loss: float = 0.0
    broken: float = 0.0
    ratio: float = 1.0
    blown: float = 0.0
    blow: float = 1.0
    loops: float = 0.0
    loop: float = 1.0
    louder: float = 1.0


SAME = Truth()


@dataclass(frozen=True)
class World:
    """How the tasks and the noise look. `success` is the mean chance of the baseline, families
    differ from each other with `spread`; `noise` is the standard deviation of the logarithm of the
    tokens of one attempt, `taste` that of the family-wise ratio between two arms. An attempt that
    reaches `limit` times the typical value of its task is stopped there and has failed."""

    success: float = 0.95
    spread: float = 4.0
    noise: float = 0.35
    taste: float = 0.15
    limit: float | None = None


def rotation(arms: Sequence[str], index: int, repetition: int) -> tuple[str, ...]:
    """The order of the arms for one task and repetition, as `arena/plan.py` makes it."""
    start = (index + repetition) % len(arms)
    return (*arms[start:], *arms[:start])


def rows_of(
    rng: random.Random,
    shape: Sequence[int],
    arms: Mapping[str, Truth],
    world: World | None = None,
    repetitions: int = 3,
    typical: Mapping[str, float] | None = None,
) -> list[AttemptRow]:
    """Every attempt of every arm. The first arm is the baseline."""
    world = world or World()
    names = tuple(arms)
    rows: list[AttemptRow] = []
    chance: dict[str, float] = {}
    wins: dict[tuple[str, str], float] = {}
    cost: dict[tuple[str, str], float] = {}
    for index, (task, family) in enumerate(tasks_of(shape)):
        if family not in chance:
            chance[family] = _chance(rng, world)
            for arm, truth in arms.items():
                is_broken = rng.random() < truth.broken
                keep = max(0.0, 1 - truth.loss / world.success)
                wins[arm, family] = 0.0 if is_broken else chance[family] * keep
                taste = 0.0 if truth == SAME else rng.gauss(0, world.taste)
                blown = truth.blow if rng.random() < truth.blown else 1.0
                cost[arm, family] = math.log(truth.ratio * blown) + taste
        size = tokens_of(index)
        top = math.inf
        if world.limit is not None:
            top = math.floor(world.limit * (typical[task] if typical else size))
        for repetition in range(repetitions):
            for arm in rotation(names, index, repetition):
                truth = arms[arm]
                loop = truth.loop if rng.random() < truth.loops else 1.0
                noise = rng.gauss(0, world.noise * truth.louder)
                tokens = round(size * loop * math.exp(cost[arm, family] + noise)) + 1
                solved = rng.random() < wins[arm, family]
                rows.append(
                    row(
                        task,
                        family,
                        arm,
                        repetition,
                        attempt=len(rows) + 1,
                        solved=solved and tokens < top,
                        tokens=int(min(tokens, top)),
                    )
                )
    return rows


def _chance(rng: random.Random, world: World) -> float:
    if world.spread == 0 or world.success == 1:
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
        protected=False,
        repetition=repetition,
        run=RUN,
        attempt=attempt,
        arm=arm,
        outcome="solved" if solved else "failed",
        incident=False,
        cost_usd=None if tokens is None else cost_of(tokens),
        tokens=tokens,
        time_ms=None if tokens is None else time_of(tokens),
        suite_sha256=SUITE,
        isolation="macos-sandbox-exec",
    )


def fixed_rows(
    shape: Sequence[int],
    arms: Mapping[str, tuple[float, float]],
    repetitions: int = 3,
) -> list[AttemptRow]:
    """Rows without chance: each arm solves the first `share` of the tasks in every repetition and
    uses `factor` times the typical tokens of the task."""
    rows: list[AttemptRow] = []
    tasks = tasks_of(shape)
    names = tuple(arms)
    for index, (task, family) in enumerate(tasks):
        for repetition in range(repetitions):
            for arm in rotation(names, index, repetition):
                share, factor = arms[arm]
                rows.append(
                    row(
                        task,
                        family,
                        arm,
                        repetition,
                        attempt=len(rows) + 1,
                        solved=index < round(share * len(tasks)),
                        tokens=round(tokens_of(index) * factor),
                    )
                )
    return rows


def typical_for(shape: Sequence[int]) -> dict[Metric, Typical]:
    """The true typical values, without the noise of an earlier run."""
    tokens = {task: tokens_of(index) for index, (task, _) in enumerate(tasks_of(shape))}
    return {
        Metric.TOKENS: Typical((EARLIER_RUN,), tokens),
        Metric.COST: Typical((EARLIER_RUN,), {task: cost_of(n) for task, n in tokens.items()}),
        Metric.TIME: Typical((EARLIER_RUN,), {task: time_of(n) for task, n in tokens.items()}),
    }


def suite_for(shape: Sequence[int], protected: Iterable[str] = (), sha256: str = SUITE) -> Suite:
    guarded = set(protected)
    return Suite(
        sha256, tuple(TaskFacts(task, family, task in guarded) for task, family in tasks_of(shape))
    )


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
    limit: float = 4.0,
    protected: Iterable[str] = (),
    suites: tuple[Suite, ...] | None = None,
    typical: Mapping[Metric, Typical] | None = None,
    allowed: Mapping[Metric, float] | None = None,
    left_out: Mapping[str, str] | None = None,
    money_unknown: bool = False,
) -> ComparisonPlan:
    if allowed is None:
        is_success = primary is Metric.SUCCESS
        allowed = {Metric.TOKENS: 1.5, Metric.COST: 1.5} if is_success else {}
    return ComparisonPlan(
        claim=claim,
        primary=primary,
        baseline="ours",
        candidates=tuple(candidates),
        noise=noise,
        suites=suites or (suite_for(shape, protected),),
        repetitions=repetitions,
        typical=typical_for(shape) if typical is None else typical,
        limit=limit,
        target=target,
        allowed=allowed,
        left_out=left_out or {},
        looks=looks,
        money_unknown=money_unknown,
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


def renumbered(rows: Iterable[AttemptRow]) -> Iterator[AttemptRow]:
    """The same rows in the order in which they stand, numbered from 1."""
    return (replace(item, attempt=number) for number, item in enumerate(rows, 1))
