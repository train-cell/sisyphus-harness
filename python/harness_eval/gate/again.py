"""When a protected task is lost (plan §4 rule 5, §10.3, H11 point 6, decision D45).

No protected task may be lost. But an attempt that goes wrong once is no loss: two equal versions
that solve 95% of their attempts would lose one of a few protected tasks in most trials. So the
first look says that a task is lost only when chance does not explain it. Every other one that was
solved less often is a suspect, and both versions do it once more, the same number of times. Lost
again is lost. There is no third look.
"""

from __future__ import annotations

import math
from collections.abc import Iterable

from harness_eval.gate.paired import Shares, shares_of
from harness_eval.gate.trial import PROTECTED, REGRESSION, Stage, Trial
from harness_eval.stats import AttemptRow


def at_once(shares: Iterable[Shares], repetitions: int, level: float) -> list[str]:
    """The protected tasks that one look is enough for: the new version never solves it and the old
    one always does, or so few solved ones among all attempts are no chance."""
    return [
        one.task
        for one in shares
        if one.protected
        and (
            (one.candidate == 0 and one.baseline == one.again == 1)
            or _chance_of_so_few(*_counts(one, repetitions), repetitions) <= level
        )
    ]


def suspects(stage: Stage, rows: Iterable[AttemptRow]) -> list[str]:
    """The protected tasks that the new version solves less often than the two runs of the old one
    together. What an incident of ours has touched speaks against the task here: a second look costs
    little, and it shows what the incident hides."""
    found = []
    for one in shares_of(stage, rows, at_best=False):
        new, old = _counts(one, stage.repetitions)
        if one.protected and 2 * new < old:
            found.append(one.task)
    return found


def second_look(trial: Trial, first: Iterable[AttemptRow]) -> Stage:
    """What the second look has to do, from the attempts of the first one. The runner and the gate
    both ask this, so nobody chooses the tasks."""
    names = suspects(trial.stages[REGRESSION], first)
    declared = trial.stages.get(PROTECTED, trial.stages[REGRESSION])
    return declared.only(lambda task: task.task in names)


def lost_again(stage: Stage, rows: Iterable[AttemptRow], fewer: int, *, at_best: bool) -> list[str]:
    """`stage` has the suspects only. There is no second run of the old version in this look."""
    return [
        one.task
        for one in shares_of(stage, rows, at_best=at_best)
        if round((one.baseline - one.candidate) * stage.repetitions) >= fewer
    ]


def _counts(one: Shares, repetitions: int) -> tuple[int, int]:
    """How many attempts the new version has solved, and how many both runs of the old one."""
    return round(one.candidate * repetitions), round((one.baseline + one.again) * repetitions)


def _chance_of_so_few(new: int, old: int, repetitions: int) -> float:
    """The exact test for two shares: `new + old` attempts of three times so many were solved. When
    it makes no difference which version did them, the new one has so few of them this often."""
    solved = new + old
    ways = sum(
        math.comb(repetitions, of_new) * math.comb(2 * repetitions, solved - of_new)
        for of_new in range(new + 1)
        if solved - of_new >= 0
    )
    return float(ways / math.comb(3 * repetitions, solved))
