"""What the final report expects, and where each thing lives (plan §11.5, §11.6, Appendix J5).

A result is a stored file with the reader that checks it. A scenario is shown in one of three ways:
by a part of a stored result (`suite`), by tests that a trace row names (`proof`), or not yet, and
then the chunk that has to bring it stands there. `check --complete` fails while one is missing.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_experiments.final.errors import FinalError

REGISTRY = Path("evals/experiments/final/registry.json")
FORMAT = "final_registry/2"
RECORDED = "evals/experiments/recorded/"
# `experiment` reads the results of E1 to E5, `pilot` those of the pilot (E6, G1 and Suite A), and
# `core` those of suite B (B1 to B4, and G2).
READERS = frozenset({"experiment", "pilot", "core"})
MEASURE_READERS = frozenset({"speed", "prompt"})
WAYS = ("suite", "proof", "chunk")
CHUNK = re.compile(r"^(?:M\d+\.\d+|gate-M\d+)$")
ROW = re.compile(r"^(?:M\d+\.\d+|gate-M\d+)-R\d+$")
SCENARIO = re.compile(r"^[ABG][1-9]$")
MILESTONE = re.compile(r"^M\d+$")
IDENTIFIER = re.compile(r"^[a-z][a-z0-9-]*$")


@dataclass(frozen=True)
class Expected:
    """One result or one measurement that the page needs."""

    id: str
    file: str
    reader: str
    answers: str
    chunk: str


@dataclass(frozen=True)
class Proof:
    """Tests that a row of docs/trace names. The row says what they show."""

    row: str
    tests: tuple[str, ...]


@dataclass(frozen=True)
class Scenario:
    """One mandatory scenario. Exactly one of `suite`, `proofs` and `chunk` is filled."""

    id: str
    milestone: str
    what: str
    suite: str | None = None
    proofs: tuple[Proof, ...] = ()
    chunk: str | None = None


@dataclass(frozen=True)
class Registry:
    results: tuple[Expected, ...]
    measures: tuple[Expected, ...]
    scenarios: tuple[Scenario, ...]

    def named(self, name: str) -> Expected:
        return next(item for item in (*self.results, *self.measures) if item.id == name)

    def missing(self, root: Path) -> tuple[str, ...]:
        """What is not there yet, in the order of the registry, with the chunk that brings it."""
        files = (*self.results, *self.measures)
        return (
            *(f"{item.id} ({item.chunk})" for item in files if not (root / item.file).is_file()),
            *(f"{item.id} ({item.chunk})" for item in self.scenarios if item.chunk is not None),
        )


def load_registry(root: Path) -> Registry:
    """The registry of the checkout at `root`, every line checked."""
    path = root / REGISTRY
    try:
        value: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise _wrong(f"{REGISTRY} cannot be read") from error
    if not isinstance(value, dict) or value.get("format") != FORMAT:
        raise _wrong(f"{REGISTRY} has another format")
    results = tuple(_expected(item, RECORDED, READERS) for item in _lines(value, "results"))
    measures = tuple(
        _expected(item, "evals/experiments/final/", MEASURE_READERS)
        for item in _lines(value, "measures")
    )
    scenarios = tuple(_scenario(item, results) for item in _lines(value, "scenarios"))
    for names in ([one.id for one in (*results, *measures)], [one.id for one in scenarios]):
        if len(set(names)) != len(names):
            raise _wrong("a name is in the registry twice")
    return Registry(results, measures, scenarios)


def _wrong(message: str) -> FinalError:
    return FinalError("ERR_FINAL_REGISTRY", message)


def _lines(value: Mapping[str, Any], key: str) -> list[dict[str, Any]]:
    lines = value.get(key)
    if (
        not isinstance(lines, list)
        or not lines
        or not all(isinstance(item, dict) for item in lines)
    ):
        raise _wrong(f"the registry needs a list of {key}")
    return lines


def _expected(item: Mapping[str, Any], folder: str, readers: frozenset[str]) -> Expected:
    name, file, reader = item.get("id"), item.get("file"), item.get("reader")
    answers, chunk = item.get("answers"), item.get("chunk")
    if not isinstance(name, str) or not IDENTIFIER.match(name):
        raise _wrong(f"a name is not an identifier: {name!r}")
    if not isinstance(file, str) or not file.startswith(folder) or ".." in file.split("/"):
        raise _wrong(f"{name}: the file must lie in {folder}")
    if reader not in readers:
        raise _wrong(f"{name}: the reader {reader!r} is unknown")
    if not isinstance(answers, str) or len(answers) < 20:
        raise _wrong(f"{name}: say in words what it answers")
    return Expected(name, file, reader, answers, _chunk(name, chunk))


def _chunk(name: str, value: Any) -> str:
    if not isinstance(value, str) or not CHUNK.match(value):
        raise _wrong(f"{name}: the chunk must look like M8.4 or gate-M5")
    return value


def _scenario(item: Mapping[str, Any], results: tuple[Expected, ...]) -> Scenario:
    name, milestone, what = (item.get(key) for key in ("id", "milestone", "what"))
    if not isinstance(name, str) or not SCENARIO.match(name):
        raise _wrong(f"a scenario name is not A1 to G9: {name!r}")
    if not isinstance(milestone, str) or not MILESTONE.match(milestone):
        raise _wrong(f"{name}: the milestone must look like M4")
    if not isinstance(what, str) or not what:
        raise _wrong(f"{name}: say what it is")
    if len(ways := [way for way in WAYS if way in item]) != 1:
        raise _wrong(f"{name}: it needs exactly one of {', '.join(WAYS)}")
    way = ways[0]
    if way == "chunk":
        return Scenario(name, milestone, what, chunk=_chunk(name, item["chunk"]))
    if way == "proof":
        return Scenario(name, milestone, what, proofs=_proofs(name, item["proof"]))
    suite = item["suite"]
    if suite not in {result.id for result in results if result.reader != "experiment"}:
        raise _wrong(f"{name}: the suite {suite!r} is no result with parts")
    return Scenario(name, milestone, what, suite=suite)


def _proofs(name: str, value: Any) -> tuple[Proof, ...]:
    if not isinstance(value, list) or not value:
        raise _wrong(f"{name}: a proof is a list of trace rows with their tests")
    found = []
    for item in value:
        row, tests = (item.get("row"), item.get("tests")) if isinstance(item, dict) else (None, ())
        if not isinstance(row, str) or not ROW.match(row):
            raise _wrong(f"{name}: a proof names a row such as M4.4-R24, not {row!r}")
        if not isinstance(tests, list) or not tests or not all(isinstance(t, str) for t in tests):
            raise _wrong(f"{name}: {row} needs the names of its tests")
        found.append(Proof(row, tuple(tests)))
    return tuple(found)
