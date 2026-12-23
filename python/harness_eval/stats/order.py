"""The order of the attempts (plan §11.4, "alternating order").

The second arm on a task may find a warm cache, and the first one a cold machine. So both arms must
come from one run and have taken every place about equally often. The runner starts each task and
repetition one arm further (`arena/plan.py`). The last round of that rotation may be incomplete,
and then two arms differ at a place by at most half the number of arms, for each suite. An arm of
the run that the plan does not name leaves a gap in the places, so it cannot be kept silent.

A baseline from an earlier run is good for a quick look, and never for "better".
"""

from __future__ import annotations

from collections import Counter

from harness_eval.stats.result import Place, Problem
from harness_eval.stats.rows import AttemptRow, Table


def order_problems(table: Table, baseline: str, candidate: str) -> tuple[Problem, ...]:
    """What keeps a difference between two arms from being theirs. Every pair must be there."""
    cells = _cells(table)
    apart = [
        Place(candidate, task, repetition)
        for (task, repetition), rows in cells.items()
        if len({row.run for row in rows if row.arm in (baseline, candidate)}) > 1
    ]
    if apart:
        text = f"{len(apart)} pairs come from two runs, so the two arms had different conditions"
        return (Problem("ERR_STATS_OTHER_RUN", text, tuple(apart)),)
    places = {arm: Counter[int]() for arm in (baseline, candidate)}
    for rows in cells.values():
        for arm, counter in places.items():
            counter[_place_of(arm, rows)] += 1
    allowed = len(table.plan.arms) // 2 * len(table.plan.suites)
    first, second = places.values()
    worst = max(first.keys() | second.keys(), key=lambda place: abs(first[place] - second[place]))
    if abs(first[worst] - second[worst]) <= allowed:
        return ()
    text = (
        f"{baseline!r} was number {worst + 1} in {first[worst]} of {len(cells)} rounds and "
        f"{candidate!r} in {second[worst]}, and a rotation leaves a difference of at most {allowed}"
    )
    return (Problem("ERR_STATS_ORDER", text),)


def _cells(table: Table) -> dict[tuple[str, int], list[AttemptRow]]:
    """The attempts of all arms for each task and repetition."""
    cells: dict[tuple[str, int], list[AttemptRow]] = {}
    for arm in table.plan.arms:
        for row in table.arm(arm):
            cells.setdefault((row.task, row.repetition), []).append(row)
    return cells


def _place_of(arm: str, rows: list[AttemptRow]) -> int:
    """How many arms started before this one in the same run. The first try of an arm counts: it
    is the one that found the machine as the others left it."""
    mine = min((row for row in rows if row.arm == arm), key=lambda row: row.attempt)
    others = {row.arm for row in rows if row.run == mine.run and row.attempt < mine.attempt}
    return len(others - {arm})
