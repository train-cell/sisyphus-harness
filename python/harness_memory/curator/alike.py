"""Texts that say nearly the same, found by their words. No model and no guess: how alike two texts
are is a number that can be counted by hand.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Callable, Hashable, Sequence
from dataclasses import dataclass
from typing import Final

from harness_memory.curator.words import Word

# So many words in a row make one mark of a text.
ROW: Final = 3
# A mark that more texts than this have is a phrase of everybody and says nothing about a pair.
COMMON: Final = 50


@dataclass(frozen=True, slots=True)
class Pair:
    one: int
    other: int
    # The share of the marks that both have, from 0 to 1.
    likeness: float


def marks(words: Sequence[Word]) -> frozenset[Hashable]:
    """The marks of a text: every few words in a row. A short text has its words."""
    texts = [word.text for word in words if not word.is_filler]
    if len(texts) < 2 * ROW:
        return frozenset(texts)
    return frozenset(tuple(texts[at : at + ROW]) for at in range(len(texts) - ROW + 1))


def pairs(
    texts: Sequence[frozenset[Hashable]],
    least: float,
    goes_on: Callable[[], bool] = lambda: True,
) -> list[Pair]:
    """Every pair that is at least so alike, the most alike first. Only texts with a common mark are
    compared. When `goes_on` says no, what was found until then is given."""
    owners: dict[Hashable, list[int]] = defaultdict(list)
    for number, text in enumerate(texts):
        for mark in text:
            owners[mark].append(number)
    found = []
    for number, text in enumerate(texts):
        if not goes_on():
            break
        common = Counter(
            other
            for mark in text
            if len(owners[mark]) <= COMMON
            for other in owners[mark]
            if other > number
        )
        for other in sorted(common):
            both = len(text & texts[other])
            likeness = both / (len(text) + len(texts[other]) - both)
            if likeness >= least:
                found.append(Pair(number, other, likeness))
    return sorted(found, key=lambda pair: (-pair.likeness, pair.one, pair.other))
