"""What a run will do: its settings, its labels and the order of its attempts (plan §11.3, §11.4).

Each (task, repetition, arm) is one cell. The arms are shuffled once by the seed; each cell then
starts the rotation at (task index + repetition) mod number of arms, so every arm takes every
position equally often and the same settings give the same order.
"""

from __future__ import annotations

import math
import random
import re
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from typing import Any, Literal, get_args

from harness_eval.arena.adapters import Arm
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import Task

DEFAULT_SEED = 1
DEFAULT_GRACE_S = 5.0
DEFAULT_OUTPUT_LIMIT = 1 << 20
MIN_OUTPUT_LIMIT = 1024
MAX_OUTPUT_LIMIT = 256 << 20
MAX_GRACE_S = 600.0
MAX_REPEAT = 10_000
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}")

Purpose = Literal["baseline", "noise", "candidate", "drift", "release"]
CacheState = Literal["cold", "warm", "unknown"]
PURPOSES: tuple[Purpose, ...] = get_args(Purpose)
CACHE_STATES: tuple[CacheState, ...] = get_args(CacheState)


@dataclass(frozen=True)
class RunSettings:
    seed: int = DEFAULT_SEED
    repeat: int = 1
    grace_s: float = DEFAULT_GRACE_S
    output_limit: int = DEFAULT_OUTPUT_LIMIT

    def __post_init__(self) -> None:
        fits = (
            1 <= self.repeat <= MAX_REPEAT
            and math.isfinite(self.grace_s)
            and 0 <= self.grace_s <= MAX_GRACE_S
            and MIN_OUTPUT_LIMIT <= self.output_limit <= MAX_OUTPUT_LIMIT
        )
        if not fits:
            raise ArenaError(
                "ERR_SETTINGS",
                "repeat is 1 to 10000, the grace time 0 to 600 seconds, "
                "the output limit 1 KiB to 256 MiB",
            )

    def as_json(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class RunLabels:
    """What the record of a run says about it, for the reader of the results."""

    suite_id: str
    purpose: Purpose = "baseline"
    experiment_id: str | None = None
    cache_state: CacheState = "unknown"

    def __post_init__(self) -> None:
        if not ID.fullmatch(self.suite_id):
            raise ArenaError(
                "ERR_LABEL", "the suite id has letters, digits and _ . : - only; give --suite-id"
            )
        if self.experiment_id is not None and not ID.fullmatch(self.experiment_id):
            raise ArenaError("ERR_LABEL", "the experiment id has letters, digits and _ . : - only")
        if self.purpose not in PURPOSES or self.cache_state not in CACHE_STATES:
            raise ArenaError("ERR_LABEL", "unknown purpose or cache state")

    def as_json(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class Cell:
    task: Task
    repetition: int
    order: tuple[Arm, ...]


def plan_cells(tasks: Sequence[Task], arms: Sequence[Arm], settings: RunSettings) -> list[Cell]:
    base = sorted(arms, key=lambda arm: arm.name)
    random.Random(f"{settings.seed}").shuffle(base)
    cells: list[Cell] = []
    for index, task in enumerate(tasks):
        for repetition in range(settings.repeat):
            start = (index + repetition) % len(base)
            cells.append(Cell(task, repetition, tuple(base[start:] + base[:start])))
    return cells
