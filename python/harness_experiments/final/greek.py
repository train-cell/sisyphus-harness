"""Greek tasks and their English twins (plan §1.2 guardrail, §0.15).

A Greek task ends in `-el` or `-gr`. Its twin is the same name without that ending, or with `-en`.
A Greek task without a twin is not compared, and the page says so. How far a gap can still be there
is said by the statistics of the Arena, with each pair of twins as one family.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from harness_eval.stats.bounds import Bounds, Side, difference
from harness_eval.stats.effects import ALL_LOST

GREEK_ENDINGS = ("-el", "-gr")
ENGLISH_ENDING = "-en"
Twins = tuple[str, str]
Marks = Iterable[tuple[str, bool]]


def twins(tasks: Iterable[str]) -> list[Twins]:
    """The pairs (Greek, English) in the order of the tasks given."""
    names = list(dict.fromkeys(tasks))
    known = set(names)
    pairs: list[Twins] = []
    for name in names:
        for ending in GREEK_ENDINGS:
            if not name.endswith(ending) or len(name) == len(ending):
                continue
            base = name[: -len(ending)]
            for english in (base, f"{base}{ENGLISH_ENDING}"):
                if english in known and english != name:
                    pairs.append((name, english))
                    break
            break
    return pairs


def shares(pairs: Sequence[Twins], marks: Marks) -> tuple[float, float] | None:
    """The share solved among the Greek attempts and among the English ones of the pairs, or None
    when there is no pair or one side has no attempt. `marks` are (task, solved) for each
    attempt."""
    if not pairs:
        return None
    greek_names = {greek for greek, _ in pairs}
    english_names = {english for _, english in pairs}
    found = list(marks)
    greek_marks = [solved for task, solved in found if task in greek_names]
    english_marks = [solved for task, solved in found if task in english_names]
    if not greek_marks or not english_marks:
        return None
    return sum(greek_marks) / len(greek_marks), sum(english_marks) / len(english_marks)


@dataclass(frozen=True)
class Gap:
    """How much more of the English twins is solved. `families` are the pairs of tasks and `pairs`
    their runs in both languages. A bound that nobody can give is infinite."""

    families: int
    pairs: int
    estimate: float
    at_least: float
    at_most: float


def gap(groups: Iterable[tuple[Sequence[Twins], Sequence[tuple[str, bool]]]]) -> Gap | None:
    """The gap over all groups, for example over the baseline of each experiment. None without a
    pair that was run in both languages."""
    found: list[float] = []
    pairs = 0
    for couples, marks in groups:
        for couple in couples:
            share = shares([couple], marks)
            if share is None:
                continue
            found.append(share[1] - share[0])
            pairs += min(sum(task == name for task, _ in marks) for name in couple)
    if not found:
        return None
    bounds = Bounds(
        math.fsum(found) / len(found),
        low=Side([(value,) for value in found], difference, ALL_LOST),
        high=Side([(-value,) for value in found], difference, ALL_LOST),
    )
    return Gap(len(found), pairs, bounds.estimate, bounds.lower(), bounds.upper())
