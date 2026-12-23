"""Where the attempts come from and in which order (plan §11.4 "alternating order", H11).

The second arm on a task may find a warm cache, and the first one a cold machine. So a difference
belongs to the arms only when all of this holds:

- Both arms come from one run, and a whole repetition of a suite does. Whoever may choose the run
  for each task gets a winner out of equal arms.
- The numbers of the run have no gap. A gap is an attempt that nobody handed in: a failure that was
  run again, or an arm that the plan does not name.
- A round (a task and a repetition with every arm) was run in one go, and not one arm in the morning
  and the other one at noon.
- The arms took every place about equally often, in each repetition and in all of them together.
  The runner starts each task and repetition one arm further (`arena/plan.py`). The last round of
  that rotation may be incomplete. Then two arms differ at a place by at most one in a repetition
  of a suite, and by at most half the number of arms in the whole suite.

A baseline from an earlier run is good for a quick look, and never for "better". A whole run that
was kept back leaves no trace here. The result names its runs, so that they can be compared with the
register of all runs.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from itertools import groupby, islice

from harness_eval.stats.plan import ComparisonPlan
from harness_eval.stats.result import Place, Problem
from harness_eval.stats.rows import AttemptRow, Table

# A task and a repetition.
Round = tuple[str, int]
# So many missing numbers are written out.
_NAMED = 5


def order_problems(table: Table, baseline: str, candidate: str) -> tuple[Problem, ...]:
    """What keeps a difference between two arms from being theirs. Every pair must be there."""
    rounds = _rounds(table)
    runs = {
        key: {row.run for row in rows if row.arm in (baseline, candidate)}
        for key, rows in rounds.items()
    }
    apart = tuple(Place(candidate, *key) for key, found in runs.items() if len(found) > 1)
    if apart:
        text = f"{len(apart)} pairs come from two runs, so the two arms had different conditions"
        return (Problem("ERR_STATS_OTHER_RUN", text, apart),)
    found = (
        _gaps(table, {run for names in runs.values() for run in names}),
        _chosen(table.plan, runs),
        _split(rounds, candidate, runs),
        _places(table.plan, rounds, baseline, candidate),
    )
    return tuple(problem for problem in found if problem is not None)


def _rounds(table: Table) -> dict[Round, list[AttemptRow]]:
    """The attempts of all arms for each task and repetition."""
    rounds: dict[Round, list[AttemptRow]] = {}
    for arm in table.plan.arms:
        for row in table.arm(arm):
            rounds.setdefault((row.task, row.repetition), []).append(row)
    return rounds


def _gaps(table: Table, runs: Iterable[str]) -> Problem | None:
    absent, first = 0, list[int]()
    for run in sorted(runs):
        numbers = {
            row.attempt for rows in table.attempts.values() for row in rows if row.run == run
        }
        absent += max(numbers) - len(numbers)
        gaps = (n for n in range(1, max(numbers)) if n not in numbers)
        first += islice(gaps, _NAMED + 1 - len(first))
    if not absent:
        return None
    more = ", ..." if len(first) > _NAMED else ""
    text = (
        f"{absent:,} attempts of the run were not handed in (no. "
        f"{', '.join(map(str, first[:_NAMED]))}{more}), and what they show is not known"
    )
    return Problem("ERR_STATS_GAP", text)


def _chosen(plan: ComparisonPlan, runs: dict[Round, set[str]]) -> Problem | None:
    of_repetition: dict[tuple[str, int], set[str]] = {}
    for (task, repetition), found in runs.items():
        of_repetition.setdefault((plan.suite_of[task], repetition), set()).update(found)
    mixed = sum(len(found) > 1 for found in of_repetition.values())
    if not mixed:
        return None
    text = (
        f"{mixed} repetitions of a suite are put together from several runs, so the better run "
        "could have been chosen for each task"
    )
    return Problem("ERR_STATS_CHOSEN_RUNS", text)


def _split(
    rounds: dict[Round, list[AttemptRow]], candidate: str, runs: dict[Round, set[str]]
) -> Problem | None:
    """Only the first try of each arm counts: a run that was interrupted goes on where it was."""
    firsts = sorted(
        (first.run, first.attempt, key)
        for key, rows in rounds.items()
        for first in _first_tries(rows).values()
        if first.run in runs[key]
    )
    stretches = Counter(key for key, _ in groupby(key for _, _, key in firsts))
    split = tuple(Place(candidate, *key) for key, times in stretches.items() if times > 1)
    if not split:
        return None
    text = f"{len(split)} rounds were not run in one go, so the arms had different hours"
    return Problem("ERR_STATS_ROUND_SPLIT", text, split)


def _places(
    plan: ComparisonPlan, rounds: dict[Round, list[AttemptRow]], baseline: str, candidate: str
) -> Problem | None:
    of_repetition: dict[tuple[str, int], list[list[AttemptRow]]] = {}
    for (task, repetition), rows in rounds.items():
        of_repetition.setdefault((plan.suite_of[task], repetition), []).append(rows)
    parts = [("", list(rounds.values()), len(plan.arms) // 2 * len(plan.suites))]
    for (_, repetition), part in sorted(of_repetition.items()):
        parts.append((f" of repetition {repetition}", part, 1))
    for name, part, allowed in parts:
        first, second = (
            Counter(_place_of(arm, rows) for rows in part) for arm in (baseline, candidate)
        )
        worst = max(first.keys() | second.keys(), key=lambda at: abs(first[at] - second[at]))
        if abs(first[worst] - second[worst]) > allowed:
            text = (
                f"{baseline!r} was number {worst + 1} in {first[worst]} of {len(part)} rounds"
                f"{name} and {candidate!r} in {second[worst]}, and a rotation leaves a difference "
                f"of at most {allowed}"
            )
            return Problem("ERR_STATS_ORDER", text)
    return None


def _first_tries(rows: Sequence[AttemptRow]) -> dict[str, AttemptRow]:
    """The first try of each arm. It is the one that found the machine as the others left it."""
    ordered = sorted(rows, key=lambda row: row.attempt, reverse=True)
    return {row.arm: row for row in ordered}


def _place_of(arm: str, rows: Sequence[AttemptRow]) -> int:
    """How many arms started before this one in the same run."""
    firsts = _first_tries(rows)
    mine = firsts.pop(arm)
    return sum(row.run == mine.run and row.attempt < mine.attempt for row in firsts.values())
