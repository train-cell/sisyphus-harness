"""The switches that the engine reads. Its own two are off until the owner switches them on, and
they count for every model: what is looked at is the harness, and not one model."""

from __future__ import annotations

from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure

OBSERVE: Final = "evolve.observe"
PROPOSE: Final = "evolve.propose"
# Learning from the words of the person: a lesson needs this switch and nothing else to be proposed.
CORRECTIONS: Final = "learning.corrections"
# Whether the skill that fits a task is looked for by its words (`packages/cli/src/parts/skill.ts`).
FITTING: Final = "skills.fitting"
EVERY_MODEL: Final = "*"


def is_on(system: KernelClient, flag_id: str, model_id: str = EVERY_MODEL) -> bool:
    """The own row of a model goes before the one for every model, as in the command line."""
    values = {}
    cursor = None
    while True:
        page = system.call("flags.list", {"cursor": cursor})
        for row in page["items"]:
            if row["flag_id"] == flag_id:
                values[row["model_id"]] = row["value"]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    value = values.get(model_id, values.get(EVERY_MODEL))
    if value is None:
        return False
    if value["kind"] != "switch":
        raise EvolveFailure("ERR_FLAG_VALUE", f"{flag_id} must be on or off")
    return value["value"] is True
