"""Which switches the lab tries, and how they stand for a model now (plan §4 rules 6 and 7, D43).

A measurement may decide about the switches that change how one run of one model works. The program
reads them from a part of the store (`packages/cli/src/parts/switches.ts`), below the word of the
person for this model and above the row for every model. A test compares both lists here with all
flags of the program, so a new flag stays red until somebody has decided about it.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from typing import Any, Final

from harness_protocol.canonical import canonical_json
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Say
from harness_evolve.propose.part import SWITCHES, of_model
from harness_evolve.switches import EVERY_MODEL

FILE: Final = "flags.json"

# Each switch with the ones without which it does nothing. They are tried together.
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
    "tools.shortlist": frozenset({"tools.deferral"}),
}

_ONLY_YOU: Final[Say] = ("only you decide about it", "γι' αυτό αποφασίζεις μόνο εσύ")
# Every other flag, by its name or by the first part of it.
LEFT_OUT: Final[Mapping[str, Say]] = {
    "runtime.check_repair": ("it is a number and no switch", "είναι αριθμός και όχι διακόπτης"),
    "runtime.prompt_cache": (
        "it changes the price of a token, and the lab counts how many there are",
        "αλλάζει την τιμή του token, ενώ το εργαστήριο μετρά πόσα είναι",
    ),
    "orchestration": (
        "it is decided before a run begins, and it can bring other models into the task",
        "αποφασίζεται πριν αρχίσει η εκτέλεση, και μπορεί να φέρει κι άλλα μοντέλα στη δουλειά",
    ),
    **dict.fromkeys(
        ("evolve", "gateway", "hooks", "learning", "record", "trust", "voice"), _ONLY_YOU
    ),
}


def why_left_out(flag_id: str) -> Say | None:
    """None for a switch that is tried, and for one that nobody here knows."""
    if flag_id in TRIED:
        return None
    return LEFT_OUT.get(flag_id) or LEFT_OUT.get(flag_id.split(".", 1)[0])


def with_needs(flags: Collection[str]) -> frozenset[str]:
    return frozenset(flags).union(*(TRIED[flag] for flag in flags))


def without(on: frozenset[str], flag: str) -> frozenset[str]:
    """The set without this one, and without the ones that do nothing when it is off."""
    return frozenset(one for one in on if one != flag and flag not in TRIED[one])


def switches_id(model_id: str) -> str:
    return f"{SWITCHES}{of_model(model_id)}"


def file_of(model_id: str, on: Collection[str]) -> bytes:
    """Every switch is named, also the ones that are off, so nothing beside the file decides."""
    switches = [{"flag_id": flag, "is_on": flag in on} for flag in sorted(TRIED)]
    return f"{canonical_json({'model_id': model_id, 'switches': switches})}\n".encode()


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
        return tuple(flag for flag in sorted(TRIED) if flag not in self.own)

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
