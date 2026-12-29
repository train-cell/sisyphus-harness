"""How the switches of the program stand for a model (plan §4 rule 7, D43): the word of the person
for this model, then what was measured for it, then the row for every model, then off. The program
reads them in the same order (`packages/cli/src/parts/switches.ts`)."""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from typing import Any, Final

from harness_memory.curator.shelf import pages
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import SWITCHES, of_model
from harness_evolve.switches import EVERY_MODEL

FILE: Final = "flags.json"

# The switches about which a measurement may decide, each with the ones without which it does
# nothing. They are tried together.
TRIED: Final[Mapping[str, frozenset[str]]] = {
    "context.background_compaction": frozenset({"context.compaction"}),
    "context.compaction": frozenset(),
    "context.evidence_lines": frozenset(),
    "context.follow_up_rules": frozenset(),
    "context.model_summary": frozenset({"context.compaction"}),
    "context.output_filters": frozenset(),
    "context.read_cache": frozenset(),
    "context.triggered_rules": frozenset(),
    "router.recipes": frozenset(),
    "runtime.input_check": frozenset(),
    "skills.fitting": frozenset(),
    "tools.code_mode": frozenset(),
    "tools.deferral": frozenset(),
    "tools.long_commands": frozenset(),
    "tools.shortlist": frozenset({"tools.deferral"}),
    "tools.steps": frozenset(),
}


def locked_in(system: KernelClient) -> frozenset[str]:
    """What its person has locked (`skills lock`, or a pin on the page). Nobody proposes to change
    it, to merge it or to put it away."""
    return frozenset(row["organ_id"] for row in pages(system, "ledger.organ_accounts")
                     if row["pinned"])  # fmt: skip


def switches_id(model_id: str) -> str:
    return f"{SWITCHES}{of_model(model_id)}"


def measured_in(files: Mapping[str, bytes], model_id: str) -> dict[str, bool]:
    """What the part says. The program ignores one that it cannot read, so nothing is built on it
    here either."""
    if not files:
        return {}
    try:
        told = json.loads(files[FILE])
        if told["model_id"] != model_id:
            raise ValueError("another model")
        found = {one["flag_id"]: one["is_on"] for one in told["switches"]}
        if not all(type(is_on) is bool for is_on in found.values()):
            raise ValueError("not a switch")
    except (KeyError, TypeError, ValueError) as problem:
        raise EvolveFailure("ERR_PART", f"{switches_id(model_id)} cannot be read") from problem
    return {flag: is_on for flag, is_on in found.items() if flag in TRIED}


@dataclass(frozen=True, slots=True)
class Standing:
    """How the switches stand for a model. `own` is the word of the person for exactly this model:
    nothing goes above it, so the lab leaves those as they are."""

    model_id: str
    own: Mapping[str, bool]
    now: frozenset[str]

    @property
    def free(self) -> tuple[str, ...]:
        """Also not one that does nothing, because the person has switched off what it needs."""
        off = {flag for flag, is_on in self.own.items() if not is_on}
        return tuple(
            flag for flag in sorted(TRIED) if flag not in self.own and off.isdisjoint(TRIED[flag])
        )

    def whole(self, on: Collection[str]) -> frozenset[str]:
        """What is on in a run with these switches: the ones of the person stay."""
        theirs = {flag for flag, is_on in self.own.items() if is_on}
        return frozenset(on).difference(self.own).union(theirs)


def standing_of(rows: Collection[Json], files: Mapping[str, bytes], model_id: str) -> Standing:
    """The own row of the model, then what was measured, then the row for every model, then off."""

    def said(model: str) -> dict[str, bool]:
        mine = [row for row in rows if row["model_id"] == model and row["flag_id"] in TRIED]
        return {row["flag_id"]: _is_on(row["value"]) for row in mine}

    own = said(model_id)
    whole = {**said(EVERY_MODEL), **measured_in(files, model_id), **own}
    return Standing(model_id, own, frozenset(flag for flag, is_on in whole.items() if is_on))


def _is_on(value: Mapping[str, Any]) -> bool:
    return value["kind"] == "switch" and value["value"] is True


def rows_of(system: KernelClient) -> list[Json]:
    rows: list[Json] = []
    cursor = None
    while True:
        page = system.call("flags.list", {"cursor": cursor})
        rows += page["items"]
        cursor = page["next_cursor"]
        if cursor is None:
            return rows
