"""The order of the flag lab's search and what its verdicts mean.

Plan §10.2, §4 rules 5 and 6, H11 point 6. The search starts with every flag off. It tries each flag
alone, then every pair of the flags that ran without hurting, and then takes the flags of the best
set away one at a time. A flag keeps its place only when taking it away is proven worse than what is
left. The order comes from a seed, so the same seed gives the same search. Nothing here runs an arm:
the comparisons come from the arena, and their verdicts from `harness_eval.stats`.
"""

from __future__ import annotations

import hashlib
import itertools
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import Final

# Pairs are the largest group that is tried together. More would cost far more runs than a small
# budget pays for, and a pair is enough to show that two flags only help or only harm together.
GROUP: Final = 2


@dataclass(frozen=True)
class Result:
    """What one comparison says about one set of flags, against the set it was compared with.

    `ran` is the flags of the set whose code ran in its trials, counted from the fires of its batch.
    `score` is the estimate of the gain in success, used only to choose between sets that help."""

    flags: frozenset[str]
    verdict: str
    ran: frozenset[str]
    score: float


def seeded(names: Iterable[str], seed: int) -> tuple[str, ...]:
    """The names in an order that depends on the seed and on the names only. A digest is used so
    that no library of the system decides the order."""
    return tuple(
        sorted(set(names), key=lambda name: hashlib.sha256(f"{seed}\n{name}".encode()).hexdigest())
    )


def alone(flags: Sequence[str]) -> tuple[frozenset[str], ...]:
    """Each flag alone, in the order of the search."""
    return tuple(frozenset({flag}) for flag in flags)


def together(pool: Sequence[str]) -> tuple[frozenset[str], ...]:
    """Every group of `GROUP` flags of the pool, in the order of the pool."""
    return tuple(frozenset(group) for group in itertools.combinations(pool, GROUP))


def pool_after_alone(results: Iterable[Result], seed: int) -> tuple[str, ...]:
    """The flags that ran and did not hurt alone. A pair can help or harm only together, so a flag
    with no effect alone is still a candidate for a pair."""
    kept = [
        next(iter(result.flags)) for result in results if result.verdict != "worse" and result.ran
    ]
    return seeded(kept, seed)


def best_of(results: Iterable[Result], seed: int) -> Result | None:
    """The set that the statistics prefer: it must be better, and of those the largest estimated
    gain. Ties go to the smaller set, and then to the order of the search."""
    better = [result for result in results if result.verdict == "better"]
    if not better:
        return None
    order = {flag: rank for rank, flag in enumerate(seeded(_all_flags(better), seed))}
    return max(
        better,
        key=lambda item: (item.score, -len(item.flags), [-order[f] for f in sorted(item.flags)]),
    )


def eliminate(
    best: frozenset[str],
    seed: int,
    judge: Callable[[frozenset[str], frozenset[str]], str],
) -> frozenset[str]:
    """Takes the flags of the best set away one at a time, in the order of the search. `judge` gets
    the set that is left (`current`) and the set without one flag (`without`), and gives the verdict
    of `without` against `current`. When that is "worse", the flag stays. Otherwise the flag goes,
    and `without` becomes the set that is left, so the next flag is judged against it. Two flags
    that
    do the same thing therefore do not both go: once one is gone, the other one is needed."""
    current = best
    for flag in seeded(best, seed):
        without = current - {flag}
        if judge(current, without) != "worse":
            current = without
    return current


def _all_flags(results: Sequence[Result]) -> list[str]:
    return sorted({flag for result in results for flag in result.flags})
