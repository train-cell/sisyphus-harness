"""Plugins of the same kind that say nearly the same, found by their words (plan H3, §10.7).

The words, the marks and the likeness are the curator's own (`harness_memory.curator`), so that
skills and plugins are compared in one way. Only plugins of one kind are compared with each other.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Final

from harness_memory.curator import alike
from harness_memory.curator.words import Words
from harness_memory.vault.index import Caller

from harness_evolve.homeostasis.account import Account

# From this share of common marks, two plugins say nearly the same (the curator's own number).
ALIKE: Final = 0.5


@dataclass(frozen=True, slots=True)
class Twins:
    one: str
    other: str
    likeness: float


def twins(system: Caller, accounts: Sequence[Account]) -> list[Twins]:
    """The pairs of plugins of one kind that say nearly the same, the most alike first."""
    by_kind: dict[str | None, list[Account]] = defaultdict(list)
    for account in accounts:
        if account.purpose.strip():
            by_kind[account.kind].append(account)
    found: list[Twins] = []
    for group in by_kind.values():
        if len(group) < 2:
            continue
        read = Words(system).of([account.purpose for account in group])
        marks = [alike.marks(words) for words in read]
        for pair in alike.pairs(marks, ALIKE):
            found.append(Twins(group[pair.one].organ_id, group[pair.other].organ_id, pair.likeness))
    return sorted(found, key=lambda twin: (-twin.likeness, twin.one, twin.other))


def with_overlap(accounts: Sequence[Account], found: Sequence[Twins]) -> list[Account]:
    """The accounts, each with the plugins that say nearly the same as it."""
    named: dict[str, list[str]] = defaultdict(list)
    for twin in found:
        named[twin.one].append(twin.other)
        named[twin.other].append(twin.one)
    return [
        replace(account, overlap=tuple(sorted(named.get(account.organ_id, []))))
        for account in accounts
    ]
