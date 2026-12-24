"""What starts a growth (plan §10.7, H3, H10 "Rank"): the same missing ability in two independent
occasions, the same manual workflow three times, or the owner's `/grow`.

The counts are the observer's own cases (M4.1). This module counts nothing itself. A denied right
is no gap: the observer files it as a permission, and only a missing ability reaches this module.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.observe.cases import GAP, REPEAT, Case, open_cases
from harness_evolve.observe.diagnose import CAPABILITY_GAP
from harness_evolve.observe.observer import Observer

# The owner writes `/grow` or `grow`, and the rest of the line says what is wanted.
_WISH: Final = re.compile(r"\A/?grow\s+(\S.*?)\s*\Z", re.IGNORECASE | re.DOTALL)
_GREEK: Final = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")


@dataclass(frozen=True, slots=True)
class Trigger:
    """One reason to grow. `capability` is the gap's signature, the run that began a repeated
    workflow, or the words of the owner."""

    kind: str
    capability: str
    independent: int
    language: str
    # The observer's case that opened it. Empty for a wish.
    case_id: str = ""


@dataclass(frozen=True, slots=True)
class Detection:
    # Whether the observer is on. Off, it sees nothing and starts nothing.
    is_on: bool
    triggers: tuple[Trigger, ...]


def detect(system: KernelClient, clock: Clock) -> Detection:
    """Reads the runs that ended since the last look, then the cases that they open."""
    Observer(system, clock).look()
    overview = open_cases(system, clock)
    if not overview.is_on:
        return Detection(False, ())
    found = [trigger_of(case) for case in overview.cases if case.kind in (GAP, REPEAT)]
    return Detection(True, tuple(found))


def trigger_of(case: Case) -> Trigger:
    """A gap that the observer has seen twice, or a workflow that it has seen three times."""
    if case.kind == GAP:
        # Only a missing ability opens a gap, and a denied right never does.
        assert case.cause == CAPABILITY_GAP
        return Trigger("gap", str(case.at), case.independent, "en", case.case_id)
    return Trigger("repeat", str(case.at), case.independent, "en", case.case_id)


def wish_of(text: str) -> Trigger | None:
    """`/grow` with the words of the owner, in Greek or in English. None for anything else."""
    found = _WISH.match(text)
    if found is None:
        return None
    wanted = found.group(1)
    language = "el" if _GREEK.search(wanted) else "en"
    return Trigger("wish", wanted, 0, language)
