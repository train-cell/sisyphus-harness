"""The least powerful kind of plugin that can do the work (plan H3, §10.7).

A kind says what a plugin is for, and the ring says what it may do: a text in 2A, a script in 2B.
The table below says which kinds can do which work. The least powerful of them is chosen, so a
need that a text can meet never gets code. Only `toolpack` has a template and a writer here, so
the other kinds are named and refused, with the reason, until they are built.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from typing import Final

TOOL: Final = "tool"
SCHEDULE: Final = "schedule"
TEXT: Final = "text"

SKILL_HOOK: Final = "skill_hook"
TOOLPACK: Final = "toolpack"
AUTOMATION: Final = "automation"

# The rings that the H3 table gives for a kind that is only text, and for one that runs code.
RING_OF: Final[dict[str, str]] = {
    SKILL_HOOK: "ring_2a",
    TOOLPACK: "ring_2b",
    AUTOMATION: "ring_2b",
}
# Which kind can do which work, from the least powerful.
CAN_DO: Final[dict[str, tuple[str, ...]]] = {
    TEXT: (SKILL_HOOK,),
    TOOL: (TOOLPACK,),
    SCHEDULE: (AUTOMATION,),
}
# The kinds that have a template and a writer in this chunk.
BUILT: Final = frozenset({TOOLPACK})
# The artifact kind that the kernel knows a kind by (`organ_kind` in the kernel's promotion method).
ARTIFACT_OF: Final[dict[str, str]] = {TOOLPACK: "verifier_script"}


# Words that name a part which only a person may change: the kernel (Ring 0), the guards and the
# ledger, and the budget (Ring 3, plan H3). This is a fail-closed guard in front of the kernel's own
# rings, not the boundary itself: a wish that names one of these is never written.
_PROTECTED: Final = (
    "kernel",
    "ring 0",
    "ring 3",
    "ring0",
    "ring3",
    "guard",
    "ledger",
    "budget",
    "πυρην",
    "προυπολογισμ",
)


def _folded(text: str) -> str:
    """Lower case, without accents: Greek is typed with them and without them."""
    decomposed = unicodedata.normalize("NFD", text.casefold())
    return "".join(one for one in decomposed if not unicodedata.combining(one))


def protected_in(words: str) -> str | None:
    """The protected word that the wish names, or None when it names none."""
    folded = _folded(words)
    return next((one for one in _PROTECTED if one in folded), None)


@dataclass(frozen=True, slots=True)
class Choice:
    kind: str
    ring: str
    # Empty when the kind is built; otherwise the plain reason why it is not.
    refused: str


def least_kind(need: str) -> Choice | None:
    """The least powerful kind that can do the work, or None when no kind can."""
    options = CAN_DO.get(need)
    if not options:
        return None
    kind = options[0]
    if kind not in BUILT:
        return Choice(kind, RING_OF[kind], f"the kind {kind} is not built yet")
    return Choice(kind, RING_OF[kind], "")
