"""The switches that the engine reads. Its own two are off until the owner switches them on, and
they count for every model: what is looked at is the harness, and not one model."""

from __future__ import annotations

import math
from typing import Any, Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure

OBSERVE: Final = "evolve.observe"
PROPOSE: Final = "evolve.propose"
# Learning from the words of the person: a lesson needs this switch and nothing else to be proposed.
CORRECTIONS: Final = "learning.corrections"
# Whether the skill that fits a task is looked for by its words (`packages/cli/src/parts/skill.ts`).
FITTING: Final = "skills.fitting"
# Whether long outputs are shortened by what they are (`packages/context/src/flags.ts`).
FILTERS: Final = "context.output_filters"
# Whether a run has the tools of the packs, and whether the model finds tools on a shelf. The tools
# of a pack stand only there (`packages/cli/src/parts/toolpacks.ts`).
GROWN_TOOLS: Final = "tools.grown"
TOOL_SHELF: Final = "tools.deferral"
EVERY_MODEL: Final = "*"


def is_on(system: KernelClient, flag_id: str, model_id: str = EVERY_MODEL) -> bool:
    """The own row of a model goes before the one for every model, as in the command line."""
    value = _value_of(system, flag_id, model_id)
    if value is None:
        return False
    if value["kind"] != "switch":
        raise EvolveFailure("ERR_FLAG_VALUE", f"{flag_id} must be on or off")
    return value["value"] is True


def is_on_for_any(system: KernelClient, flag_id: str) -> bool:
    """Whether one model at least has it on."""
    on = {"kind": "switch", "value": True}
    return any(value == on for value in _values_of(system, flag_id).values())


def number_of(system: KernelClient, flag_id: str) -> float:
    """The number that is set for every model, and zero when nothing is set."""
    value = _value_of(system, flag_id, EVERY_MODEL)
    if value is None:
        return 0.0
    if value["kind"] != "number" or not math.isfinite(value["value"]):
        raise EvolveFailure("ERR_FLAG_VALUE", f"{flag_id} must be a number")
    return float(value["value"])


def _value_of(system: KernelClient, flag_id: str, model_id: str) -> dict[str, Any] | None:
    values = _values_of(system, flag_id)
    return values.get(model_id, values.get(EVERY_MODEL))


def _values_of(system: KernelClient, flag_id: str) -> dict[str, dict[str, Any]]:
    values: dict[str, dict[str, Any]] = {}
    cursor = None
    while True:
        page = system.call("flags.list", {"cursor": cursor})
        for row in page["items"]:
            if row["flag_id"] == flag_id:
                values[row["model_id"]] = row["value"]
        cursor = page["next_cursor"]
        if cursor is None:
            return values
