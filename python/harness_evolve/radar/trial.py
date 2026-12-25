"""The way of an idea card from `new` to its end (plan §10.1 step 11, §10.2, H10).

A person names the card and the case, because a card is text of a stranger and says nothing about
what goes wrong here. The change comes from the rules of the proposer for that case, and never from
the card. The proposal names the card and the card names the proposal. When the gate or the owner
has decided about the proposal, the card gets the same end with the same reason."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import GONE
from harness_evolve.radar.cards import list_cards

_TESTED: Final = "case {case_id}, proposal {candidate_id}"
_PROPOSAL: Final = re.compile(r"\bproposal (cand-[0-9a-f]{32})\b")
# The kernel keeps no longer reason of a card. The one of a proposal may be as long by itself.
_LONGEST_REASON: Final = 1000
_ENDS: Final = {"promoted": "adopted", **dict.fromkeys(GONE, "rejected")}


@dataclass(frozen=True, slots=True)
class Ended:
    idea_id: str
    state: str
    reason: str


def new_card(system: KernelClient, idea_id: str) -> dict[str, Any]:
    """The card, if a trial may still begin with it."""
    card = next((one for one in list_cards(system) if one["idea_id"] == idea_id), None)
    if card is None:
        raise EvolveFailure("ERR_IDEA_NOT_FOUND", "no idea card has this ID")
    if card["state"] != "new":
        raise EvolveFailure("ERR_IDEA_STATE", f"the card is {card['state']} and not new")
    return card


def now_tested(system: KernelClient, idea_id: str, case_id: str, made: Proposal) -> dict[str, Any]:
    """The card is `testing` from now on, and says with what."""
    reason = _TESTED.format(case_id=case_id, candidate_id=made.candidate_id)
    return _move(system, idea_id, "testing", reason, "new")


def close(system: KernelClient, idea_id: str, reason: str) -> dict[str, Any]:
    """A person does not want the idea. It stays with the reason, so that it does not come again."""
    if not reason.strip():
        raise EvolveFailure("ERR_IDEA_REASON", "a rejected idea needs a reason")
    return _move(system, idea_id, "rejected", reason.strip(), None)


def settle(system: KernelClient, candidates: Iterable[dict[str, Any]]) -> list[Ended]:
    """Gives every card in a trial the end of its proposal, when that one has an end."""
    waits = {}
    for card in list_cards(system):
        found = _PROPOSAL.search(card["reason"] or "") if card["state"] == "testing" else None
        if found is not None:
            waits[found.group(1)] = card["idea_id"]
    done = []
    for one in candidates if waits else ():
        candidate = one["candidate"]
        idea_id = waits.get(candidate["candidate_id"])
        to = _ENDS.get(candidate["status"])
        if idea_id is not None and to is not None:
            why = f"{candidate['candidate_id']}: {one['reason'] or candidate['status']}"
            if len(why) > _LONGEST_REASON:
                why = why[: _LONGEST_REASON - 1] + "…"
            _move(system, idea_id, to, why, "testing")
            done.append(Ended(idea_id, to, why))
    return done


def _move(
    system: KernelClient, idea_id: str, to: str, reason: str, expected: str | None
) -> dict[str, Any]:
    wish = {"idea_id": idea_id, "to": to, "reason": reason, "expected": expected}
    # A card gets into each state once, so this names the command.
    card: dict[str, Any] = system.call(
        "ideas.resolve", {**wish, "command_id": f"radar-{to}-{idea_id}"}
    )
    return card
