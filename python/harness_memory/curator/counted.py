"""Since when somebody counts what the skills are used for (plan §9.3, H9).

A skill is unused only when somebody has looked for its use, and for as long as the curator looks
back. So the curator asks here first. The switches are the ones of the person: one counts what tasks
have used, once they have ended, and the other gives a task the skill that fits it. Without the
second one a skill is used only by its name, and that nobody has typed it says little.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final

from harness_memory.curator.shelf import pages
from harness_memory.vault.index import Caller

COUNTS: Final = "evolve.observe"
FITS: Final = "skills.fitting"
EVERY_MODEL: Final = "*"
# So long the curator looks back.
ACCOUNT: Final = timedelta(days=30)

OFF: Final = "off"
LATELY: Final = "lately"
BEHIND: Final = "behind"


@dataclass(frozen=True, slots=True)
class Uncounted:
    """Why nobody can say that a skill is unused."""

    # off, lately, or behind: a task has ended, and nobody has read yet what it used
    code: str
    # The switch that it is about, or "".
    switch: str
    reason: str


def why_uncounted(system: Caller, now: datetime) -> Uncounted | None:
    """None when the use of every skill is known for all the days that the curator looks back."""
    on: dict[str, datetime] = {}
    for row in pages(system, "flags.list"):
        name, value = row["flag_id"], row["value"]
        # The harness is looked at as a whole, and a skill can be given to one model only.
        is_for_us = name == FITS or (name == COUNTS and row["model_id"] == EVERY_MODEL)
        if is_for_us and value["kind"] == "switch" and value["value"] is True:
            since = datetime.fromisoformat(row["updated_at"]).astimezone(UTC)
            on[name] = min(since, on.get(name, since))
    for name in (COUNTS, FITS):
        if name not in on:
            return Uncounted(OFF, name, f"{name} is off, so nobody knows what is unused")
    for name in (COUNTS, FITS):
        # A moment that is still to come belongs to a clock that went back.
        if now - on[name] < ACCOUNT:
            day = on[name].date().isoformat()
            return Uncounted(
                LATELY, name, f"{name} is on since {day}, and the account has {ACCOUNT.days} days"
            )
    if system.call("ledger.observe", {"limit": 1})["runs"]:
        return Uncounted(BEHIND, "", "tasks have ended, and nobody has read yet what they used")
    return None
