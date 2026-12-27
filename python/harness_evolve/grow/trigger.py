"""What starts a growth (plan §10.7, H3, H10 "Rank"): the same missing ability in two independent
occasions, the same manual workflow three times, or the owner's `/grow`.

The counts are the observer's own cases (M4.1). This module counts nothing itself. A denied right
is no gap: the observer files it as a permission, and only a missing ability reaches this module.

A workflow that comes again and again needs no new tool: a skill keeps its steps, and a text is the
smaller change (H3). So it is named, and the person is told what helps.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from typing import Final

from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.grow.look import named_by
from harness_evolve.observe.cases import GAP, Case, open_cases
from harness_evolve.observe.examples import ENGLISH, GREEK
from harness_evolve.observe.observer import Observer

# The owner writes `/grow` or `grow`, and the rest of the line says what is wanted.
_WISH: Final = re.compile(r"\A/?grow\s+(\S.*?)\s*\Z", re.IGNORECASE | re.DOTALL)
_GREEK: Final = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")


@dataclass(frozen=True, slots=True)
class Wish:
    """What the owner has asked for, in their own words and in their language."""

    capability: str
    language: str


def shown(name: str) -> str:
    """The name of a missing tool as a person reads it: `tool:` before it is for the observer."""
    return name.removeprefix("tool:")


def wish_of(text: str, language: str = ENGLISH) -> Wish | None:
    """`/grow` with the words of the owner, in Greek or in English. None for anything else.
    `language` is the one of the person, and Greek letters say it too."""
    found = _WISH.match(text)
    if found is None:
        return None
    wanted = found.group(1)
    return Wish(wanted, GREEK if _GREEK.search(wanted) else language)


def open_ones(system: KernelClient, clock: Clock, kind: str) -> list[Case]:
    """The open cases of one kind, the ones with most occasions first. The runs that ended since the
    last look are read before, so one that ended a moment ago counts."""
    Observer(system, clock).look()
    return [one for one in open_cases(system, clock).cases if one.kind == kind]


def gap_named(system: KernelClient, clock: Clock, wish: str, language: str) -> Case | None:
    """The open gap with the most occasions that the owner's words name, or None. A wish names a
    gap only when every word of it is in the name of the missing tool (`look.named_by`). To a
    person the underscores of such a name are spaces."""
    gaps = open_ones(system, clock, GAP)
    names = [shown(one.at or "").replace("_", " ") for one in gaps]
    named = named_by(system, wish, names)
    if not named:
        return None
    # A gap has no language of its own: the person's words say which one they speak.
    chosen = next(one for one, name in zip(gaps, names, strict=True) if name == named[0])
    return replace(chosen, language=language)


def goal_of(system: KernelClient, case: Case) -> str:
    """What the person had asked for in the first run of a repeated work, on one line."""
    try:
        run = system.call("run.get", {"run_id": case.at})
    except KernelError as problem:
        if problem.code != "ERR_NOT_FOUND":
            raise
        return ""
    goal = " ".join(str(run["contract"]["goal"]).split())
    return goal if len(goal) <= 80 else f"{goal[:79]}…"
