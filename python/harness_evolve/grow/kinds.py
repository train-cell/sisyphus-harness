"""The least powerful kind of plugin that can do the work (plan H3, §10.7).

A kind says what a plugin is for, and the ring says what it may do: a text in 2A, a script in 2B.
The table below says which kinds can do which work. The least powerful of them is chosen, so a
need that a text can meet never gets code. A tool is written by a model (`plugin`), and a job is
made of the words and the times of the person (`job`). The other kinds are named and refused, with
the reason, until they are built.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Final

from harness_protocol.brand_generated import NAME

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
BUILT: Final = frozenset({TOOLPACK, AUTOMATION})
# The kind under which the store keeps it (`KERNEL_KIND` in `packages/organ-sdk/src/kinds.ts`).
ARTIFACT_OF: Final[dict[str, str]] = {TOOLPACK: "mcp_policy", AUTOMATION: "cron_blueprint"}


# What names a part of the program that only a person changes: the kernel, the guards, the ledger
# and the limits (Ring 0 and Ring 3, plan H3). The words alone are ordinary ones, and somebody can
# want a tool for the budget of a house or for the ledger of a shop. So a part counts only when the
# wish says whose it is, or when nothing else has that name. This is a plain answer in good time,
# and not the border: a grown pack has no right that could reach any of it.
_PART_EN: Final = (
    r"(?:kernels?|guards?|guardrails?|ledger|budgets?|(?:spending )?limits?|sandbox"
    r"|polic(?:y|ies)|permissions?|approvals?|promotion gate)"
)
_PART_EL: Final = (
    r"(?:πυρην\w*|φρουρ\w*|καθολικ\w*|προυπολογισμ\w*|ορι(?:ο|α|ου|ων)|sandbox|πολιτικ\w*"
    r"|δικαιωματ\w*|εγκρισ\w*|kernel|ledger|budget)"
)
_OUR_NAME: Final = re.escape(NAME.casefold())
_US: Final = rf"(?:harness|{_OUR_NAME}|{_OUR_NAME}-harness)"
_PROTECTED: Final = re.compile(
    "|".join(
        (
            # Nothing else is called like this.
            r"\bring[ -]?[03]\b",
            r"\bkill ?switch\b",
            r"\bδακτυλι\w* [03]\b",
            r"\bharness-(?:kernel|guards|ledger|store|trust|protocol)\b",
            # In English the owner stands before it or after it.
            rf"\b{_US}(?:'?s)? (?:own )?{_PART_EN}\b",
            rf"\byour (?:own )?{_PART_EN}\b",
            rf"\b{_PART_EN} of (?:the |this )?(?:{_US}|yours|yourself)\b",
            # In Greek after it, and a name also before it.
            rf"\b{_PART_EL} (?:σου|του {_US}|{_US}|αυτου του προγραμματοσ)\b",
            rf"\b(?:του )?{_US} (?:ο|η|το|τον|την|τα|τουσ|τισ) {_PART_EL}\b",
        )
    )
)


def protected_in(wish: str) -> str | None:
    """What the wish says of a part of the program itself, in the words of the person, or None."""
    folded, places = _folded(wish)
    found = _PROTECTED.search(folded)
    if found is None:
        return None
    return wish[places[found.start()] : places[found.end() - 1] + 1]


def _folded(text: str) -> tuple[str, list[int]]:
    """Small letters without accents, because Greek is typed with them and without them, and the
    place of each letter in the text."""
    letters, places = [], []
    for place, letter in enumerate(text):
        for one in unicodedata.normalize("NFD", letter.casefold()):
            if not unicodedata.combining(one):
                letters.append(" " if one.isspace() else one)
                places.append(place)
    return "".join(letters), places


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
