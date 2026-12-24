"""The flags the lab may try, written out by name, and where each one stands for a model.

Plan §10.2, card M4.5, H11 points 1 and 2. The names come from the lists below, not from the stored
rows: a fresh home has no rows, and a row that somebody has stored does not make a flag exist.
Every flag of the program is in one of the two lists, written out by name. `KNOWN_FLAGS` of
packages/cli/src/work/flags.ts is the program's own list, and a test compares it with these two
lists: a new flag makes that test red until somebody decides whether the lab may try it. A flag the
lab may try is searched only when it is a switch; a number or a text is listed and never searched.
The rows say how a flag stands: an own row of the model wins over the row for every model, and
without either a flag is off.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.observe.record import Json
from harness_evolve.switches import EVERY_MODEL

# The flags that the lab may try. Runtime, context, tools, the orchestration modes that run inside
# the program, the recipes of the router and the fitting of skills.
TRIED: Final[tuple[str, ...]] = (
    "runtime.check_repair",
    "runtime.prompt_cache",
    "context.background_compaction",
    "context.compaction",
    "context.evidence_lines",
    "context.follow_up_rules",
    "context.model_summary",
    "context.output_filters",
    "context.read_cache",
    "context.triggered_rules",
    "tools.code_mode",
    "tools.deferral",
    "orchestration.critic",
    "orchestration.parallel",
    "orchestration.planned",
    "orchestration.scripted",
    "router.recipes",
    "skills.fitting",
)
# Of those, the ones that are not switches: they are listed and never searched.
NOT_SWITCH: Final[tuple[str, ...]] = ("runtime.check_repair",)
# Every other flag of the program. Each is listed with its reason and never tried.
NOT_TRIED: Final[tuple[str, ...]] = (
    "evolve.observe",
    "evolve.propose",
    "hooks.enabled",
    "orchestration.external",
)
REASON: Final = "not in the list of the lab"
PAGE: Final = 200


@dataclass(frozen=True)
class Catalogue:
    """What the lab may search for one model, and where each flag stands for it now."""

    model_id: str
    # The switches that the lab tries, in name order.
    searched: tuple[str, ...]
    # The searched switches that are on for the model now. The search starts from all off; this is
    # the state the product runs with, which the final comparison starts from (H11 point 5).
    stored_on: frozenset[str]
    # The flags that are never tried, with the reason.
    kept_out: dict[str, str]
    # The flags that the lab may try, but are not switches.
    not_switches: tuple[str, ...]
    # Stored rows for flags that the program does not have, and that the lab does not know.
    unknown: tuple[str, ...]


def read(system: KernelClient, model_id: str) -> Catalogue:
    """The catalogue of one model, from the list above and the stored rows."""
    rows = _stored(system)
    on = {flag: _is_on(rows, flag, model_id) for flag in TRIED}
    searched = tuple(sorted(flag for flag in TRIED if flag not in NOT_SWITCH))
    known = set(TRIED) | set(NOT_TRIED)
    return Catalogue(
        model_id=model_id,
        searched=searched,
        stored_on=frozenset(flag for flag in searched if on[flag]),
        kept_out={flag: REASON for flag in NOT_TRIED},
        not_switches=tuple(flag for flag in TRIED if flag in NOT_SWITCH),
        unknown=tuple(sorted({row["flag_id"] for row in rows} - known)),
    )


def _is_on(rows: list[Json], flag: str, model_id: str) -> bool:
    """An own row of the model wins over the row for every model; without either it is off."""
    mine = [row for row in rows if row["flag_id"] == flag]
    row = next((r for r in mine if r["model_id"] == model_id), None)
    if row is None:
        row = next((r for r in mine if r["model_id"] == EVERY_MODEL), None)
    if row is None:
        return False
    value = row["value"]
    return value["kind"] == "switch" and value["value"] is True


def _stored(system: KernelClient) -> list[Json]:
    """Every stored row, all pages. The rows only say how a flag stands; they name nothing new."""
    rows: list[Json] = []
    cursor: str | None = None
    while True:
        params: Json = {"limit": PAGE}
        if cursor is not None:
            params["cursor"] = cursor
        page = system.call("flags.list", params)
        rows.extend(page["items"])
        cursor = page.get("next_cursor")
        if cursor is None:
            return rows
