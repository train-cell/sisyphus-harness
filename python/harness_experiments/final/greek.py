"""Greek tasks and their English twins (plan §1.2 guardrail, §0.15).

A Greek task ends in `-el` or `-gr`. Its twin is the same name without that ending, or with `-en`.
A Greek task without a twin is not compared, and the page says so.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence

GREEK_ENDINGS = ("-el", "-gr")
ENGLISH_ENDING = "-en"


def twins(tasks: Iterable[str]) -> list[tuple[str, str]]:
    """The pairs (Greek, English) in the order of the tasks given."""
    names = list(dict.fromkeys(tasks))
    known = set(names)
    pairs: list[tuple[str, str]] = []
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


def shares(
    pairs: Sequence[tuple[str, str]], marks: Iterable[tuple[str, bool]]
) -> tuple[float, float] | None:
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
