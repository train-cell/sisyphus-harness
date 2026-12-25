"""How much work a trial is, by the rules of the gate (plan §11.3, §11.4). Whoever proposes a change
sets the money for exactly this aside, and whoever makes the trial does no more."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass

from harness_eval.gate.policy import Policy
from harness_eval.gate.trial import (
    ARMS,
    FIX,
    MEASURED,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    REPAIR,
    SEALED,
    arms_of,
)


@dataclass(frozen=True)
class Size:
    """How often each task is done, and the seed of the order of the versions."""

    repetitions: Mapping[str, int]
    usual: int = 3
    seed: int = 1
    # No attempt may use more, whatever its task allows. None when nobody pays for it.
    tokens_each: int | None = None


def size_for(
    policy: Policy, benefit: str, open_tasks: int, *, seed: int = 1, tokens_each: int | None = None
) -> Size:
    """The smallest trial that the rules can accept with so many open tasks."""
    rules = policy.regression
    often = max(rules.repetitions, math.ceil(rules.pairs / max(1, open_tasks)))
    repetitions = {
        REGRESSION: often,
        PROTECTED: policy.protected.repetitions,
        PRIVATE: policy.private.repetitions,
        SEALED: policy.sealed.repetitions,
    }
    if benefit == FIX:
        repetitions[REPAIR] = policy.benefit.repetitions
    return Size(repetitions, rules.repetitions, seed, tokens_each)


def size_of_drift(
    policy: Policy, tasks: int, *, seed: int = 1, tokens_each: int | None = None
) -> Size:
    """All live parts against the last good state, in one stage with all suites."""
    rules = policy.regression
    often = max(rules.repetitions, math.ceil(policy.drift.pairs / max(1, tasks)))
    return Size({REGRESSION: often}, rules.repetitions, seed, tokens_each)


def attempts_of_drift(policy: Policy, tasks: int) -> int:
    size = size_of_drift(policy, tasks)
    return tasks * (size.repetitions[REGRESSION] * len(ARMS) + size.usual)


def tasks_for(policy: Policy, open_tasks: int, protected_tasks: int = 0) -> dict[str, int]:
    """How many tasks each stage has at most. An unseen family has one task."""
    private = policy.private
    return {
        REGRESSION: open_tasks,
        PROTECTED: protected_tasks,
        REPAIR: policy.benefit.examples,
        PRIVATE: max(private.families, math.ceil(private.pairs / private.repetitions)),
        SEALED: policy.sealed.families,
    }


def attempts_of(policy: Policy, benefit: str, open_tasks: int, protected_tasks: int) -> int:
    """All attempts of a trial that goes to its end, with the runs that show what is usual and with
    a second look at every protected task."""
    size = size_for(policy, benefit, open_tasks)
    tasks = tasks_for(policy, open_tasks, protected_tasks)
    compared = sum(
        tasks[name] * often * len(arms_of(name)) for name, often in size.repetitions.items()
    )
    return compared + sum(tasks[name] * size.usual for name in MEASURED)
