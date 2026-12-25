"""One set of switches against another one, on the tasks that were run (plan §4 rule 5, H11).

This is for the search only. The gate asks whether a change is good for tasks that nobody has seen,
and it needs hundreds of attempts for that (D17). Here the question is smaller: on these tasks, is
the difference larger than the one between runs of the same set? If the set made no difference, any
three attempts of a task could have been the ones with it. So the attempts of each task are dealt
out again many times, and that shows how often chance alone does as much.

A lost task is believed sooner than anything else: it counts by itself. A difference in tokens has
to hold for all sets of a comparison together, because the best of many always looks good.

The tokens of some attempts nobody could count, for example of one that has crashed. For a saving
they count against the set: as much as they may be there, and as usual on the other side. To call a
set dearer they count as much as they may be on both sides, because with two measures chance alone
would do it: with one attempt in twenty uncounted that was every third set that changes nothing.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from random import Random
from typing import Final

from harness_eval.stats import AttemptRow

from harness_evolve.flaglab.search import HARMS, HELPS, SAME, SOLVES_MORE, UNKNOWN, Seen

DEALS: Final = 2_000
# How often chance alone may do as much.
CHANCE: Final = 0.05
# A smaller saving is not worth another switch.
LEAST_GAIN: Final = 0.05


type Tries = Mapping[str, list[_Try]]


@dataclass(frozen=True, slots=True)
class _Try:
    # Tokens in units of what the task usually needs, so that a large task does not decide alone.
    work: float
    is_solved: bool


@dataclass(frozen=True, slots=True)
class _Sum:
    work: float
    solved: int
    tries: int

    @property
    def each(self) -> float | None:
        """For one solved task. The work of the failed ones is in it."""
        return self.work / self.solved if self.solved else None


def compared(
    rows: Sequence[AttemptRow],
    against: frozenset[str],
    sets: Mapping[str, frozenset[str]],
    usual: Mapping[str, float],
    limit: float,
    seed: int,
) -> list[Seen]:
    """`sets` are the arms with something else. All other rows are runs of `against`. `usual` is
    what a task needs, and no attempt counts for more than `limit` times as much."""
    random = Random(seed)
    others = [row for row in rows if row.arm not in sets]
    base = _by_task(others, usual, limit, unknown=1.0)
    fair = _by_task(others, usual, limit, unknown=limit)
    found = []
    for arm, on in sets.items():
        mine = _by_task([row for row in rows if row.arm == arm], usual, limit, unknown=limit)
        found.append(_one(mine, base, fair, on, against, len(sets), random))
    return found


def _by_task(
    rows: Sequence[AttemptRow], usual: Mapping[str, float], limit: float, unknown: float
) -> dict[str, list[_Try]]:
    found: dict[str, list[_Try]] = {}
    for row in rows:
        work = unknown if row.tokens is None else min(limit, row.tokens / usual[row.task])
        found.setdefault(row.task, []).append(_Try(work, row.outcome == "solved"))
    return found


def _one(
    mine: Tries,
    base: Tries,
    fair: Tries,
    on: frozenset[str],
    against: frozenset[str],
    sets: int,
    random: Random,
) -> Seen:
    tasks = sorted(mine)
    here, there = (_plus([_sum(side[task]) for task in tasks]) for side in (mine, base))
    ratio = _ratio(here, there)
    lower, upper = _bounds(mine, base, tasks, random)
    fewer, more, cheaper, dearer = _chances(mine, base, tasks, random)
    if fair != base:
        *_, dearer = _chances(mine, fair, tasks, random)

    is_cheaper, is_more, is_dearer = (one * sets < CHANCE for one in (cheaper, more, dearer))
    if there.solved == 0 and here.solved == 0:
        word = UNKNOWN
    elif fewer < CHANCE:
        word = HARMS
    elif is_cheaper and ratio is not None and ratio <= 1 - LEAST_GAIN:
        word = HELPS
    elif is_more:
        word = SOLVES_MORE
    else:
        word = HARMS if is_dearer else SAME
    better = tuple(task for task in tasks if _is_better(_sum(mine[task]), _sum(base[task])))
    return Seen(on, against, word, here.solved, here.tries, ratio, lower, upper, better)


def _is_better(here: _Sum, there: _Sum) -> bool:
    solved, before = here.solved / here.tries, there.solved / there.tries
    is_cheaper = here.work / here.tries < there.work / there.tries
    return solved > before or (solved == before > 0 and is_cheaper)


def _chances(
    mine: Tries, base: Tries, tasks: Sequence[str], random: Random
) -> tuple[float, float, float, float]:
    """How often a deal solves as few, solves as many, is as cheap, is as dear."""
    # Everything that a deal can give the set in one task.
    hands = [
        [_sum(hand) for hand in combinations([*mine[task], *base[task]], len(mine[task]))]
        for task in tasks
    ]
    every = _plus([_sum([*mine[task], *base[task]]) for task in tasks])
    here = _plus([_sum(mine[task]) for task in tasks])
    seen = _order(here, every)
    times = [1, 1, 1, 1]
    for _ in range(DEALS):
        dealt = _plus([random.choice(hand) for hand in hands])
        order = _order(dealt, every)
        times[0] += dealt.solved <= here.solved
        times[1] += dealt.solved >= here.solved
        times[2] += order <= seen
        times[3] += order >= seen
    fewer, more, cheaper, dearer = (count / (DEALS + 1) for count in times)
    return fewer, more, cheaper, dearer


def _order(part: _Sum, every: _Sum) -> float:
    rest = _Sum(every.work - part.work, every.solved - part.solved, every.tries - part.tries)
    ratio = _ratio(part, rest)
    return math.inf if ratio is None else ratio


def _bounds(
    mine: Tries, base: Tries, tasks: Sequence[str], random: Random
) -> tuple[float | None, float | None]:
    """How far the saving depends on which tasks these are: whole tasks are drawn again, because
    the attempts of one task belong together. A draw in which nothing is solved says nothing about a
    saving, so it stands at the bad end of both bounds. None when a bound would be such a draw."""
    sums = [(_sum(mine[task]), _sum(base[task])) for task in tasks]
    ratios = []
    for _ in range(DEALS):
        drawn = random.choices(sums, k=len(sums))
        ratios.append(
            _ratio(_plus([here for here, _ in drawn]), _plus([base for _, base in drawn]))
        )
    edge = round(DEALS * CHANCE)
    lower = sorted(-math.inf if one is None else one for one in ratios)[edge]
    upper = sorted(math.inf if one is None else one for one in ratios)[-edge - 1]
    return (lower if math.isfinite(lower) else None), (upper if math.isfinite(upper) else None)


def _ratio(here: _Sum, there: _Sum) -> float | None:
    """What a solved task needs, against the other side. None when a side has solved nothing."""
    if here.each is None or not there.each:
        return None
    return here.each / there.each


def _sum(tries: Sequence[_Try]) -> _Sum:
    return _Sum(sum(one.work for one in tries), sum(one.is_solved for one in tries), len(tries))


def _plus(sums: Sequence[_Sum]) -> _Sum:
    work, solved, tries = 0.0, 0, 0
    for one in sums:
        work, solved, tries = work + one.work, solved + one.solved, tries + one.tries
    return _Sum(work, solved, tries)
