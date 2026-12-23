"""The input of the statistics: one row for each attempt, and the check against the plan (§11.3).

A row that contradicts the plan or another row is refused. A row that is not there is named later.
Nothing is left out in silence, because a lost row changes a verdict without a trace.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import get_args

from harness_protocol.arena_run_generated import AttemptOutcome

from harness_eval.stats.errors import StatsError
from harness_eval.stats.plan import SHA256, ComparisonPlan, normal_name

OUTCOMES: tuple[str, ...] = get_args(AttemptOutcome)
SOLVED = "solved"


@dataclass(frozen=True)
class AttemptRow:
    """One attempt. None is unknown, never zero.

    `attempt` is its number in its run, and a run has one suite. `tokens` are fresh input, cached
    input and output together. `isolation` is the wall around the judged code; None means that no
    judged code ran. `incident` means that the fault was ours: the attempt was interrupted or could
    not be graded, so its outcome says nothing about the arm. The list `incidents` of the runner is
    something else: it holds notes, also about an ordinary failure, and must not set this flag.
    """

    task: str
    family: str
    repetition: int
    attempt: int
    arm: str
    outcome: str
    cost_usd: float | None
    tokens: int | None
    time_ms: int | None
    suite_sha256: str
    isolation: str | None
    incident: bool = False
    protected: bool = False

    def __post_init__(self) -> None:
        for name in ("task", "family", "arm"):
            value = getattr(self, name)
            self._demand(isinstance(value, str) and value != "", f"{name} is a name")
            object.__setattr__(self, name, normal_name(value))
        self._demand(_is_whole(self.repetition), "repetition is a whole number from 0")
        self._demand(_is_whole(self.attempt) and self.attempt > 0, "attempt counts from 1")
        self._demand(self.outcome in OUTCOMES, f"outcome is one of {', '.join(OUTCOMES)}")
        self._demand(self.cost_usd is None or _is_amount(self.cost_usd), "cost is 0 or more")
        for name in ("tokens", "time_ms"):
            value = getattr(self, name)
            self._demand(value is None or _is_whole(value), f"{name} is a whole number from 0")
        self._demand(
            isinstance(self.suite_sha256, str) and bool(SHA256.fullmatch(self.suite_sha256)),
            "the suite is named by its SHA-256 digest",
        )
        self._demand(
            self.isolation is None or (isinstance(self.isolation, str) and self.isolation != ""),
            "isolation names a wall or is None",
        )
        self._demand(
            isinstance(self.incident, bool) and isinstance(self.protected, bool),
            "incident and protected are true or false",
        )
        self._demand(
            not (self.incident and self.outcome == SOLVED), "an incident is no verified success"
        )

    @property
    def solved(self) -> bool:
        return self.outcome == SOLVED

    def _demand(self, is_right: bool, message: str) -> None:
        if not is_right:
            place = f"arm {self.arm!r}, task {self.task!r}, attempt {self.attempt!r}"
            raise StatsError("ERR_STATS_ROW", f"{place}: {message}")


@dataclass(frozen=True)
class Table:
    """Every attempt, by arm and task, in an order that does not depend on the input."""

    plan: ComparisonPlan
    families: Mapping[str, str]
    protected: frozenset[str]
    attempts: Mapping[tuple[str, str], tuple[AttemptRow, ...]]

    def of(self, arm: str, task: str) -> tuple[AttemptRow, ...]:
        return self.attempts.get((arm, task), ())

    def arm(self, arm: str) -> tuple[AttemptRow, ...]:
        return tuple(row for task in sorted(self.plan.tasks) for row in self.of(arm, task))

    def missing(self, arm: str) -> tuple[tuple[str, int], ...]:
        """The declared repetitions of an arm that have no attempt at all."""
        there = {(row.task, row.repetition) for row in self.arm(arm)}
        return tuple(
            (task, repetition)
            for task in sorted(self.plan.tasks)
            for repetition in range(self.plan.repetitions)
            if (task, repetition) not in there
        )


def read_rows(rows: Iterable[AttemptRow], plan: ComparisonPlan) -> Table:
    """Sort the rows into a table, or refuse them as a whole."""
    ordered = sorted(rows, key=lambda row: (row.arm, row.task, row.repetition, row.attempt))
    declared = {
        "arm": frozenset(plan.arms),
        "task": frozenset(plan.tasks),
        "repetition": frozenset(range(plan.repetitions)),
    }
    for row in ordered:
        if row.suite_sha256 not in plan.suites:
            raise StatsError("ERR_STATS_SUITE", f"{_place(row)}: its suite is not declared")
        for what, names in declared.items():
            if getattr(row, what) not in names:
                raise StatsError(
                    "ERR_STATS_UNDECLARED", f"{_place(row)}: this {what} is not declared"
                )
    _refuse_doubles(ordered)
    facts: dict[str, tuple[str, str, bool]] = {}
    attempts: dict[tuple[str, str], list[AttemptRow]] = {}
    for row in ordered:
        fact = (row.family, row.suite_sha256, row.protected)
        if facts.setdefault(row.task, fact) != fact:
            raise StatsError(
                "ERR_STATS_TASK_DIFFERS",
                f"task {row.task!r} has two families, suites or protections in the rows",
            )
        attempts.setdefault((row.arm, row.task), []).append(row)
    return Table(
        plan=plan,
        families={task: family for task, (family, _, _) in facts.items()},
        protected=frozenset(task for task, (_, _, protected) in facts.items() if protected),
        attempts={cell: tuple(found) for cell, found in attempts.items()},
    )


def _refuse_doubles(rows: list[AttemptRow]) -> None:
    # A run has one suite and counts from 1, so two suites may have the same number.
    numbers = Counter((row.arm, row.suite_sha256, row.attempt) for row in rows)
    results = Counter((row.arm, row.task, row.repetition) for row in rows if not row.incident)
    for row in rows:
        if numbers[row.arm, row.suite_sha256, row.attempt] > 1:
            raise StatsError("ERR_STATS_DOUBLE_ROW", f"{_place(row)} is there twice")
        if results[row.arm, row.task, row.repetition] > 1:
            raise StatsError("ERR_STATS_DOUBLE_RESULT", f"{_place(row)} has more than one result")


def _place(row: AttemptRow) -> str:
    return f"arm {row.arm!r}, task {row.task!r}, repetition {row.repetition}, no. {row.attempt}"


def _is_whole(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _is_amount(value: object) -> bool:
    if not isinstance(value, int | float) or isinstance(value, bool):
        return False
    return math.isfinite(value) and value >= 0
