"""How an idea card starts an experiment (plan §10.2, H10): only through `harness_evolve.propose`.

A card names no change, no part and no candidate. The change comes from the proposer's fixed rules
for a case that the observer has found in real work. The card moves from `new` to `testing` only
when the proposer has made one proposal, and its reason names that proposal. A card never installs
anything: the proposal is a candidate that waits for the gate, like any other (plan §10.1).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import NoProposal, Proposer

_LIST_LIMIT: Final = 50


@dataclass(frozen=True, slots=True)
class TrialStart:
    started: bool
    # `started` when a candidate was made, otherwise the proposer's code, or `not_new`.
    code: str
    reason: str
    candidate_id: str | None


def start_trial(
    system: KernelClient,
    home: Path,
    clock: Clock,
    idea_id: str,
    case: Case,
    shown: Reproduction,
) -> TrialStart:
    """Asks the proposer for one change for the case, and moves the card to `testing` when it made
    one. A switch that is off refuses with the proposer's own error, and the card stays new."""
    card = find_card(system, idea_id)
    if card["state"] != "new":
        return TrialStart(False, "not_new", f"the card is {card['state']}", None)
    made = Proposer(system, home, clock).propose(case, shown)
    if isinstance(made, NoProposal):
        return TrialStart(False, made.code, made.reason, None)
    system.call(
        "ideas.resolve",
        {
            "idea_id": idea_id,
            "to": "testing",
            "reason": f"proposal {made.candidate_id}",
            "expected": "new",
            "command_id": f"radar-trial-{idea_id}-{made.candidate_id}",
        },
    )
    return TrialStart(True, "started", f"proposal {made.candidate_id}", made.candidate_id)


def find_card(system: KernelClient, idea_id: str) -> dict[str, Any]:
    """The card with this id, read through the kernel's list. A missing card is a failure."""
    cursor: str | None = None
    while True:
        page = system.call("ideas.list", {"limit": _LIST_LIMIT, "cursor": cursor})
        for card in page["items"]:
            if card["idea_id"] == idea_id:
                found: dict[str, Any] = card
                return found
        cursor = page["next_cursor"]
        if cursor is None:
            raise EvolveFailure("ERR_IDEA_NOT_FOUND", "no idea card has this id")
