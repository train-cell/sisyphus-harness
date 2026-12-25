"""The order of the search and what it learns on the way (plan §10.2, §4 rules 5 and 6, H11).

It begins with every switch off. Each one is tried alone, then two together, and then the ones that
helped are taken away one after the other. One stays only when it is worse without it. At last the
set that is left is compared with what the program does now. This is a search and no proof: a
change that comes of it goes through the gate like every other one (H11 point 4).

Nothing here starts a program. `Bench` makes the runs.
"""

from __future__ import annotations

import hashlib
import itertools
from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import dataclass, field
from typing import Final, Protocol

from harness_evolve.flaglab.catalogue import with_needs, without

# Fewer tokens for a solved task, and none of the solved tasks lost.
HELPS: Final = "helps"
# It loses solved tasks, or it needs more tokens and gives nothing for them.
HARMS: Final = "harms"
# It solves more, and nobody has seen that it saves something. Whether that is worth it, a person
# says.
SOLVES_MORE: Final = "solves_more"
# No difference that is larger than the one between two runs of the same.
SAME: Final = "no_difference"
UNKNOWN: Final = "unknown"
GOOD: Final = frozenset({HELPS, SOLVES_MORE})
# The runs of the last comparison: what is used now twice, and the set that was found.
LAST: Final = 3


@dataclass(frozen=True, slots=True)
class Seen:
    """One set of switches against another one, from the runs of one batch."""

    on: frozenset[str]
    against: frozenset[str]
    word: str
    solved: int
    attempts: int
    # Tokens for a solved task, as a part of what the other set needs, with its two bounds.
    tokens: float | None = None
    lower: float | None = None
    upper: float | None = None

    @property
    def order(self) -> tuple[float, int, list[str]]:
        """The one that saves most, then the smaller one."""
        return (1.0 if self.tokens is None else self.tokens, len(self.on), sorted(self.on))


class Bench(Protocol):
    """Makes the runs of a comparison. It raises `NoRoom` when the budget does not hold them."""

    def compare(self, against: frozenset[str], sets: Sequence[frozenset[str]]) -> list[Seen]: ...

    def room(self) -> int:
        """So many sets, each with all its runs, still fit into the budget."""
        ...

    @property
    def fired(self) -> Collection[str]:
        """The switches that have changed something in at least one run."""
        ...


class NoRoom(Exception):
    """The budget does not hold the next runs."""


@dataclass
class Found:
    """What is known so far. It is right also when the search ends in the middle."""

    seen: list[Seen] = field(default_factory=list)
    tried: list[str] = field(default_factory=list)
    # There was no room for these any more.
    not_tried: list[str] = field(default_factory=list)
    pairs_left: int = 0
    # The set that is left, when the search came so far, and what it is against the one of now.
    kept: frozenset[str] | None = None
    last: Seen | None = None

    def alone(self, flag: str) -> Seen | None:
        """What a switch does when only the ones that it needs are on beside it."""
        wanted = with_needs({flag})
        return next(
            (one for one in self.seen if one.on - one.against == wanted - one.against), None
        )


def seeded(names: Iterable[str], seed: int) -> list[str]:
    """An order that nobody has chosen, and the same one each time."""
    return sorted(set(names), key=lambda name: hashlib.sha256(f"{seed}\n{name}".encode()).digest())


def search(
    bench: Bench,
    free: Collection[str],
    now: frozenset[str],
    seed: int,
    found: Found,
    *,
    fixed: frozenset[str] = frozenset(),
) -> None:
    """`free` may be tried. `fixed` is on in every set, because the person has said so, and all sets
    here are named without it. `found` grows on the way."""

    def compare(against: frozenset[str], sets: Sequence[frozenset[str]]) -> list[Seen]:
        # Two baselines stand beside the sets, and the last comparison needs its room too.
        if len(sets) + 2 > bench.room():
            raise NoRoom
        seen = bench.compare(against | fixed, [one | fixed for one in sets])
        found.seen += seen
        return seen

    off: frozenset[str] = frozenset()
    order = seeded(free, seed)
    place = max(0, bench.room() - 2 - LAST)
    found.tried, found.not_tried = order[:place], order[place:]
    if not found.tried:
        raise NoRoom
    alone = {flag: with_needs({flag}) - fixed for flag in found.tried}
    seen = compare(off, _each_once(alone.values()))
    word = {one.on - fixed: one.word for one in seen}

    # A switch that changed nothing in any run changes nothing beside another one either.
    could = [flag for flag in found.tried if flag in bench.fired and word[alone[flag]] != HARMS]
    pairs = _each_once(
        both
        for one, other in itertools.combinations(could, 2)
        if (both := alone[one] | alone[other]) not in word
    )
    # Two that help alone meet later in any case, so they come last.
    helped = [flag for flag in could if word[alone[flag]] in GOOD]
    pairs.sort(key=lambda both: sum(alone[flag] <= both for flag in helped) > 1)
    place = max(0, bench.room() - 2 - LAST)
    pairs, found.pairs_left = pairs[:place], len(pairs[place:])
    if pairs:
        seen += compare(off, pairs)

    good = [one for one in seen if one.word in GOOD]
    if not good:
        found.kept = off
        return _against_now(compare, found, now)
    all_of_them = off.union(*(one.on - fixed for one in good))
    if all_of_them not in {one.on - fixed for one in seen}:
        # Two that help can stand in each other's way, so the whole set has to show that it helps.
        good += [one for one in compare(off, [all_of_them]) if one.word in GOOD]
    kept = min(good, key=lambda one: one.order).on - fixed
    while kept:
        smaller = _each_once(without(kept, flag) for flag in seeded(kept, seed))
        needless = [one for one in compare(kept, smaller) if one.word in (SAME, HELPS)]
        if not needless:
            break
        kept = min(needless, key=lambda one: one.order).on - fixed
    found.kept = kept
    return _against_now(compare, found, now)


def _against_now(
    compare: Callable[[frozenset[str], Sequence[frozenset[str]]], list[Seen]],
    found: Found,
    now: frozenset[str],
) -> None:
    assert found.kept is not None
    if found.kept != now:
        [found.last] = compare(now, [found.kept])


def _each_once(sets: Iterable[frozenset[str]]) -> list[frozenset[str]]:
    return list(dict.fromkeys(sets))
