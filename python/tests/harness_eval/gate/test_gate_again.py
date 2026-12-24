"""How often a protected task is called lost (decision D45). The chances are exact: every outcome of
both looks goes through the rule of the gate, and each one counts as often as it happens."""

from __future__ import annotations

import math
from collections.abc import Iterator
from functools import cache
from itertools import product

import pytest
from harness_eval.gate.again import at_once, lost_again, suspects
from harness_eval.gate.paired import Shares
from harness_eval.gate.trial import AGAIN, BASELINE, CANDIDATE, Stage
from harness_eval.stats import AttemptRow, Suite, TaskFacts
from tests.harness_eval.gate.gate_kit import POLICY
from tests.harness_eval.stats.synthetic import run_named

# With 36 open tasks each one is done four times. Six of them are protected.
OFTEN, TASKS = 4, 6
RULES = POLICY.protected


def stage(repetitions: int) -> Stage:
    suite = Suite(run_named("suite"), (TaskFacts("task", "family", True),))
    return Stage((suite,), ({"task": {"time_limit_s": 1, "token_limit": 1}},), repetitions, 7)


def rows(repetitions: int, **solved: int) -> Iterator[AttemptRow]:
    names = {"old": BASELINE, "same": AGAIN, "new": CANDIDATE}
    for number, (arm, count) in product(range(repetitions), solved.items()):
        yield AttemptRow(
            task="task", family="family", protected=True, repetition=number,
            run=run_named("run"), attempt=number + 1, arm=names[arm],
            outcome="solved" if number < count else "failed", incident=False,
            cost_usd=None, tokens=1, time_ms=1, suite_sha256=run_named("suite"), isolation=None,
        )  # fmt: skip


@cache
def first_look(old: int, same: int, new: int) -> str:
    share = Shares("task", "family", True, old / OFTEN, same / OFTEN, new / OFTEN)
    if at_once([share], OFTEN, RULES.level):
        return "lost"
    seen = suspects(stage(OFTEN), rows(OFTEN, old=old, same=same, new=new))
    return "suspect" if seen else "fine"


@cache
def is_lost_again(old: int, new: int) -> bool:
    found = rows(RULES.repetitions, old=old, new=new)
    return bool(lost_again(stage(RULES.repetitions), found, RULES.fewer, at_best=True))


def chance(solved: int, count: int, share: float) -> float:
    return math.comb(count, solved) * share**solved * (1 - share) ** (count - solved)


def refused(old: float, new: float) -> float:
    """How often one protected task is called lost when the versions solve it so often."""
    lost, suspect = 0.0, 0.0
    for one, two, three in product(range(OFTEN + 1), repeat=3):
        often = chance(one, OFTEN, old) * chance(two, OFTEN, old) * chance(three, OFTEN, new)
        match first_look(one, two, three):
            case "lost":
                lost += often
            case "suspect":
                suspect += often
    count = RULES.repetitions
    again = sum(
        chance(one, count, old) * chance(two, count, new)
        for one, two in product(range(count + 1), repeat=2)
        if is_lost_again(one, two)
    )
    return lost + suspect * again


@pytest.mark.parametrize(
    ("share", "of_hundred"), [(1.0, 0.0), (0.99, 0.1), (0.95, 5.1), (0.9, 18.3), (0.8, 37.0)]
)
def test_how_often_equal_versions_are_refused(share: float, of_hundred: float) -> None:
    """With one look and without a rule for chance it was 0, 21, 63, 81 and 90."""
    found = 1 - (1 - refused(share, share)) ** TASKS
    assert 100 * found == pytest.approx(of_hundred, abs=0.06)


@pytest.mark.parametrize(
    ("old", "new", "of_hundred"),
    [(1, 0, 100), (1, 0.5, 92.5), (0.95, 0.5, 88), (0.95, 0.7, 52), (0.95, 0.8, 26)],
)
def test_how_often_a_real_loss_is_found(old: float, new: float, of_hundred: float) -> None:
    assert 100 * refused(old, new) == pytest.approx(of_hundred, abs=0.6)


def test_a_task_that_is_never_solved_any_more_is_lost() -> None:
    """At once when the old version always solves it, and else the second look finds it."""
    assert first_look(OFTEN, OFTEN, 0) == "lost"
    assert refused(0.95, 0) > 0.9999


def test_only_protected_tasks_are_judged_alone() -> None:
    share = Shares("task", "family", False, 1, 1, 0)
    assert at_once([share], OFTEN, RULES.level) == []
