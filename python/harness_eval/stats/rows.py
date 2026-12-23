"""The input of the statistics: one row for each attempt, and the check against the plan (§11.3).

A row that contradicts the plan or another row is refused, also when it names another family for its
task or another protection. A row that is not there is named later. Nothing is left out in silence,
because a lost row changes a verdict without a trace.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import get_args

from harness_protocol.arena_run_generated import AttemptOutcome

from harness_eval.stats.errors import StatsError
from harness_eval.stats.facts import is_digest, is_number, normal_name
from harness_eval.stats.plan import ComparisonPlan

OUTCOMES: tuple[str, ...] = get_args(AttemptOutcome)
SOLVED = "solved"
CRASHED = "crashed"


@dataclass(frozen=True)
class AttemptRow:
    """One attempt. None is unknown, never zero, and nothing here has a default: what is left out
    in silence would look like good news.

    `run` is the SHA-256 digest of the journal that the attempt comes from, and `attempt` is its
    number there, so the numbers of a run are the order of its attempts. A name would not do: the
    plan names the run of the typical values by its digest, and it must be another run. `family` and
    `protected` must be those of the plan. `tokens` are fresh input, cached input and output
    together. `isolation` is the wall around the judged code; None means that no judged code ran.

    `incident` means that the fault was ours: the attempt was interrupted or could not be graded,
    so its outcome says nothing about the arm. Such an attempt is a crash. The list `incidents` of
    the runner is something else: it holds notes, also about an ordinary failure, and must not set
    this flag.
    """

    task: str
    family: str
    protected: bool
    repetition: int
    run: str
    attempt: int
    arm: str
    outcome: str
    incident: bool
    cost_usd: float | None
    tokens: int | None
    time_ms: int | None
    suite_sha256: str
    isolation: str | None

    def __post_init__(self) -> None:
        for name in ("task", "family", "arm"):
            value = getattr(self, name)
            self._demand(isinstance(value, str) and value != "", f"{name} is a name")
            object.__setattr__(self, name, normal_name(value))
        self._demand(is_digest(self.run), "the run is named by the SHA-256 digest of its journal")
        self._demand(_is_whole(self.repetition), "repetition is a whole number from 0")
        self._demand(_is_whole(self.attempt) and self.attempt > 0, "attempt counts from 1")
        self._demand(self.outcome in OUTCOMES, f"outcome is one of {', '.join(OUTCOMES)}")
        self._demand(self.cost_usd is None or _is_amount(self.cost_usd), "cost is 0 or more")
        for name in ("tokens", "time_ms"):
            value = getattr(self, name)
            self._demand(value is None or _is_whole(value), f"{name} is a whole number from 0")
        self._demand(
            is_digest(self.suite_sha256),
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
            not self.incident or self.outcome == CRASHED,
            "an incident is a crash; an attempt that failed or ran out of time is a result",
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
    attempts: Mapping[tuple[str, str], tuple[AttemptRow, ...]]

    def of(self, arm: str, task: str) -> tuple[AttemptRow, ...]:
        return self.attempts.get((arm, task), ())

    def arm(self, arm: str) -> tuple[AttemptRow, ...]:
        return tuple(row for task in self.plan.tasks for row in self.of(arm, task))

    def missing(self, arm: str) -> tuple[tuple[str, int], ...]:
        """The declared repetitions of an arm that have no attempt at all."""
        there = {(row.task, row.repetition) for row in self.arm(arm)}
        return tuple(
            (task, repetition)
            for task in self.plan.tasks
            for repetition in range(self.plan.repetitions)
            if (task, repetition) not in there
        )


def read_rows(rows: Iterable[AttemptRow], plan: ComparisonPlan) -> Table:
    """Sort the rows into a table, or refuse them as a whole."""
    ordered = sorted(
        rows, key=lambda row: (row.arm, row.task, row.repetition, row.run, row.attempt)
    )
    for row in ordered:
        _refuse_undeclared(row, plan)
    _refuse_doubles(ordered)
    attempts: dict[tuple[str, str], list[AttemptRow]] = {}
    for row in ordered:
        attempts.setdefault((row.arm, row.task), []).append(row)
    return Table(plan, {cell: tuple(found) for cell, found in attempts.items()})


def _position(row: AttemptRow) -> tuple[str, str, int, str, int]:
    return row.arm, row.task, row.repetition, row.run, row.attempt


def _refuse_undeclared(row: AttemptRow, plan: ComparisonPlan) -> None:
    if row.suite_sha256 not in {suite.sha256 for suite in plan.suites}:
        raise StatsError("ERR_STATS_SUITE", f"{_place(row)}: its suite is not declared")
    if row.arm not in plan.arms:
        raise StatsError("ERR_STATS_UNDECLARED", f"{_place(row)}: this arm is not declared")
    if row.task not in plan.facts:
        raise StatsError("ERR_STATS_UNDECLARED", f"{_place(row)}: this task is not declared")
    if row.repetition >= plan.repetitions:
        raise StatsError("ERR_STATS_UNDECLARED", f"{_place(row)}: this repetition is not declared")
    declared = plan.facts[row.task]
    for what, there, here in (
        ("suite", plan.suite_of[row.task], row.suite_sha256),
        ("family", declared.family, row.family),
        ("protection", declared.protected, row.protected),
    ):
        if there != here:
            raise StatsError(
                "ERR_STATS_TASK_DIFFERS",
                f"{_place(row)}: the {what} is {here!r} here and {there!r} in the plan",
            )
    if plan.money_unknown and row.cost_usd is not None:
        raise StatsError(
            "ERR_STATS_PRICE_KNOWN",
            f"{_place(row)}: it has a price, and the plan says that the cost in money is unknown",
        )
    if row.run in {run for item in plan.typical.values() for run in item.runs}:
        raise StatsError(
            "ERR_STATS_SAME_RUN", f"{_place(row)}: the typical values come from this very run"
        )


def _refuse_doubles(rows: Sequence[AttemptRow]) -> None:
    numbers = Counter((row.run, row.attempt) for row in rows)
    results = Counter((row.arm, row.task, row.repetition) for row in rows if not row.incident)
    for row in rows:
        if numbers[row.run, row.attempt] > 1:
            raise StatsError("ERR_STATS_DOUBLE_ROW", f"{_place(row)}: this number is there twice")
        if results[row.arm, row.task, row.repetition] > 1:
            raise StatsError("ERR_STATS_DOUBLE_RESULT", f"{_place(row)} has more than one result")


def _place(row: AttemptRow) -> str:
    return (
        f"arm {row.arm!r}, task {row.task!r}, repetition {row.repetition}, "
        f"run {row.run!r}, no. {row.attempt}"
    )


def _is_whole(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _is_amount(value: object) -> bool:
    return is_number(value) and value >= 0  # type: ignore[operator]
