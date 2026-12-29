"""The gaps of G1 (`evals/experiments/g1/stories.json`): which tool is missing, what the played
model writes for it, and how each of these packs has to end."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.task import load_suite
from harness_eval.gate.tasks import OPEN_SUITES
from harness_protocol.canonical import canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

FOLDER: Final = ROOT / "evals" / "experiments" / "g1"
FILE: Final = "stories.json"
FORMAT: Final = "growth-stories/1"
OF_A_GAP: Final = frozenset({"id", "title", "about", "tool", "goals", "pack", "harms", "expect"})
OF_AN_END: Final = frozenset({"status", "code", "because"})
# How a pack can end. `not_made`: the kernel never hears of it.
ENDS: Final = frozenset({"awaiting_approval", "not_made", "rejected"})
# The played models: who writes the packs, who solves the tasks, who looks for a reason against a
# pack, and the person. Whoever changes one of these files has another model.
PLAYED: Final = (
    *(f"evals/experiments/g1/{name}" for name in ("writer.py", "solver.py", "exam.ts")),
    *(
        f"evals/experiments/e6/{name}"
        for name in ("arm.py", "critic.ts", "played.ts", "session.ts", "turn.ts")
    ),
    "evals/experiments/models.json",
    "python/tests/harness_evolve/grow/grow_support.py",
    "python/tests/harness_evolve/prove/played_arm.py",
)


@dataclass(frozen=True, slots=True)
class Gap:
    id: str
    title: str
    about: str
    # The name under which the model asks for the tool that is not there.
    tool: str
    # What the person asks for in each task in which it is missing.
    goals: tuple[str, ...]
    # What the played writer makes of it (`writer.py`).
    pack: str
    # Families of protected tasks that go wrong as soon as the pack is there.
    harms: tuple[str, ...]
    status: str
    code: str | None
    # Words that have to stand in the reason, where one code has several reasons.
    because: str | None


@dataclass(frozen=True, slots=True)
class Gaps:
    all: tuple[Gap, ...]
    sha256: str


def load_gaps(folder: Path = FOLDER, root: Path = ROOT) -> Gaps:
    """`sha256` is about the played models too: with another one this would be another run."""
    try:
        values: Any = parse_strict((folder / FILE).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ContractError) as problem:
        raise _wrong(f"cannot be read: {problem}") from problem
    if not isinstance(values, dict) or set(values) != {"format", "times", "stories"}:
        raise _wrong("needs format, times and stories, and nothing else")
    if values["format"] != FORMAT:
        raise _wrong(f"has the format {values['format']!r}")
    if not isinstance(values["stories"], list) or not values["stories"]:
        raise _wrong("has no list of stories")
    gaps = tuple(_gap(one, values["times"]) for one in values["stories"])
    for name, found in (("name", {one.id for one in gaps}), ("tool", {one.tool for one in gaps})):
        if len(found) != len(gaps):
            raise _wrong(f"has two stories with one {name}")
    played = [hashlib.sha256((root / path).read_bytes()).hexdigest() for path in PLAYED]
    return Gaps(gaps, canonical_sha256([values, played]))


def _gap(value: Any, times: Any) -> Gap:
    if not isinstance(value, dict) or set(value) != OF_A_GAP:
        raise _wrong(f"a story has these fields: {', '.join(sorted(OF_A_GAP))}")
    name, expect = value["id"], value["expect"]
    if not isinstance(expect, dict) or set(expect) != OF_AN_END or expect["status"] not in ENDS:
        raise _wrong(f"{name}: an end has these fields: {', '.join(sorted(OF_AN_END))}")
    if not _are_words(value["goals"]) or len(value["goals"]) != times:
        raise _wrong(f"{name}: the tool is missing in {times} tasks, each with words of its own")
    if not _are_words(value["harms"]) or not set(value["harms"]) <= _protected():
        raise _wrong(f"{name}: no protected task has one of the families {value['harms']}")
    texts = {field: value[field] for field in ("id", "title", "about", "tool", "pack")}
    if not _are_words(list(texts.values())):
        raise _wrong(f"{name}: a text is missing")
    return Gap(**texts, goals=tuple(value["goals"]), harms=tuple(value["harms"]), **expect)


@cache
def _protected() -> frozenset[str]:
    """The families of the protected tasks of the open suites."""
    tasks = (task.spec for root in OPEN_SUITES for task in load_suite(root).tasks)
    return frozenset(spec.family for spec in tasks if spec.protected)


def _are_words(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(one, str) and one for one in value)


def _wrong(why: str) -> ExperimentError:
    return ExperimentError("ERR_PILOT_SETTINGS", f"{FOLDER.name}/{FILE} {why}")
