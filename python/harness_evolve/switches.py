"""The two switches of the engine. Both are off until the owner switches them on, and they count for
every model: what is looked at is the harness, and not one model."""

from __future__ import annotations

from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure

OBSERVE: Final = "evolve.observe"
PROPOSE: Final = "evolve.propose"
# Learning from the words of the person: a lesson needs this switch and nothing else to be proposed.
CORRECTIONS: Final = "learning.corrections"
EVERY_MODEL: Final = "*"


def is_on(system: KernelClient, flag_id: str) -> bool:
    cursor = None
    while True:
        page = system.call("flags.list", {"cursor": cursor})
        for row in page["items"]:
            if row["flag_id"] == flag_id and row["model_id"] == EVERY_MODEL:
                value = row["value"]
                if value["kind"] != "switch":
                    raise EvolveFailure("ERR_FLAG_VALUE", f"{flag_id} must be on or off")
                return value["value"] is True
        cursor = page["next_cursor"]
        if cursor is None:
            return False
