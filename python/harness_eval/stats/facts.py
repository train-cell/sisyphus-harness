"""What is known about the tasks before the first run (plan §11.3, §11.4, H11).

The family of a task and its protection come from the manifests of its suite, and its typical value
from an earlier run of the baseline. The rows of a run can only confirm them.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

from harness_eval.graders.model import TaskSpec
from harness_eval.stats.errors import StatsError

SHA256 = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True, order=True)
class TaskFacts:
    task: str
    family: str
    protected: bool

    def __post_init__(self) -> None:
        for name in ("task", "family"):
            object.__setattr__(self, name, names_of(name, (getattr(self, name),))[0])
        demand(isinstance(self.protected, bool), "protected is true or false")


@dataclass(frozen=True, order=True)
class Suite:
    """Every task of a suite, and the digest that names the suite exactly."""

    sha256: str
    tasks: tuple[TaskFacts, ...]

    def __post_init__(self) -> None:
        demand(is_digest(self.sha256), "a suite is named by its SHA-256 digest")
        object.__setattr__(self, "tasks", tuple(sorted(self.tasks)))
        names_of("tasks of a suite", [task.task for task in self.tasks])


@dataclass(frozen=True)
class Typical:
    """What the baseline usually needs for each task, and the digests of the runs that showed it:
    one for each suite.

    The same number divides both arms, so values that are all too high or too low cost power and
    make no false claim. A value that is too high for just the tasks where the candidate is dear
    hides them. That is why a saving must also be there in units of today (`ratios.py`), and why the
    gate has to make these values again from the runs that they name.
    """

    runs: tuple[str, ...]
    values: Mapping[str, float]

    def __post_init__(self) -> None:
        demand(
            isinstance(self.runs, tuple)
            and all(map(is_digest, self.runs))
            and len(set(self.runs)) == len(self.runs) > 0,
            "the earlier runs are named by their SHA-256 digests, each once",
        )
        object.__setattr__(self, "runs", tuple(sorted(self.runs)))
        tasks = names_of("typical values", tuple(self.values))
        values = dict(sorted(zip(tasks, self.values.values(), strict=True)))
        demand(
            all(is_number(value) and value > 0 for value in values.values()),
            "a typical value is a number above 0",
        )
        object.__setattr__(self, "values", values)


class LoadedTask(Protocol):
    @property
    def spec(self) -> TaskSpec: ...


class LoadedSuite(Protocol):
    """A suite as the runner loads it: its manifests and the digest that its rows carry."""

    @property
    def digest(self) -> str: ...

    @property
    def tasks(self) -> Sequence[LoadedTask]: ...


def from_suites(loaded: Iterable[LoadedSuite]) -> tuple[Suite, ...]:
    """The facts of whole suites, read from their manifests and from nowhere else."""
    return tuple(
        Suite(
            suite.digest,
            tuple(
                TaskFacts(task.spec.id, task.spec.family, task.spec.protected)
                for task in suite.tasks
            ),
        )
        for suite in loaded
    )


def normal_name(name: str) -> str:
    """One writing for one name: Greek with a combined accent and Greek with a separate one are
    the same task."""
    return unicodedata.normalize("NFC", name)


def names_of(what: str, names: Sequence[str]) -> tuple[str, ...]:
    demand(
        not isinstance(names, str) and all(isinstance(name, str) and name for name in names),
        f"{what}: a list of names that are not empty",
    )
    normal = tuple(normal_name(name) for name in names)
    demand(bool(normal), f"{what}: at least one is needed")
    demand(len(set(normal)) == len(normal), f"{what}: a name is there twice")
    return normal


def is_digest(value: object) -> bool:
    return isinstance(value, str) and bool(SHA256.fullmatch(value))


def is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def demand(is_right: bool, message: str) -> None:
    if not is_right:
        raise StatsError("ERR_STATS_PLAN", message)
