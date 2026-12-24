"""Small comparisons that the statistics of the arena have no bound for: whether a repair helps on
the examples of its weakness, and whether anything is lost on a few sealed tasks. Every task counts
once, whatever its number of repetitions."""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from harness_eval.gate.trial import AGAIN, BASELINE, CANDIDATE, Stage
from harness_eval.stats import AttemptRow


@dataclass(frozen=True, slots=True)
class Shares:
    """The share of the repetitions of one task that each arm has solved."""

    task: str
    family: str
    protected: bool
    baseline: float
    again: float
    candidate: float

    @property
    def gain(self) -> float:
        return self.candidate - self.baseline


def shares_of(stage: Stage, rows: Iterable[AttemptRow], *, at_best: bool) -> tuple[Shares, ...]:
    """A repetition that an incident of ours has touched, or that is not there, says nothing safe.
    At best it speaks for the candidate and at worst against it, whatever a later attempt says. A
    loss counts only when it is there at best, and a gain only when it is there at worst."""
    solved: dict[tuple[str, str], set[int]] = {}
    ended: dict[tuple[str, str], set[int]] = {}
    cut: dict[tuple[str, str], set[int]] = {}
    for row in rows:
        kind = cut if row.incident else solved if row.solved else ended
        kind.setdefault((row.task, row.arm), set()).add(row.repetition)

    def share(task: str, arm: str) -> float:
        place = (task, arm)
        clean = (solved.get(place, set()) | ended.get(place, set())) - cut.get(place, set())
        count = len(solved.get(place, set()) & clean)
        if at_best == (arm == CANDIDATE):
            count += stage.repetitions - len(clean)
        return count / stage.repetitions

    return tuple(
        Shares(
            task.task,
            task.family,
            task.protected,
            *(share(task.task, arm) for arm in (BASELINE, AGAIN, CANDIDATE)),
        )
        for task in stage.tasks
    )


def mean_gain(shares: Sequence[Shares]) -> float:
    return math.fsum(one.gain for one in shares) / len(shares)


def mean_noise(shares: Sequence[Shares]) -> float:
    """How far two runs of the same version lie apart."""
    return abs(math.fsum(one.again - one.baseline for one in shares)) / len(shares)


def chance_of_wins(wins: int, losses: int) -> float:
    """The exact sign test: how often a coin gives at least so many wins in so many tasks that
    differ. Tasks without a difference say nothing."""
    tosses = wins + losses
    ways = sum(math.comb(tosses, heads) for heads in range(wins, tosses + 1))
    return float(ways / 2**tosses)


def chance_of_loss(solved: int, tries: int, solved_before: int, tries_before: int) -> float:
    """How often luck alone gives at most so many solved tries now, when nothing has changed: the
    exact test of Fisher for one task."""
    solved_of_all, everything = solved + solved_before, tries + tries_before
    ways = sum(
        math.comb(solved_of_all, count) * math.comb(everything - solved_of_all, tries - count)
        for count in range(max(0, tries - (everything - solved_of_all)), solved + 1)
    )
    return float(ways / math.comb(everything, tries))


def wins_and_losses(shares: Sequence[Shares]) -> tuple[int, int]:
    return sum(one.gain > 0 for one in shares), sum(one.gain < 0 for one in shares)
