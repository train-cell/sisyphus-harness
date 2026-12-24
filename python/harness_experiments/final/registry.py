"""The results that the final report expects, and where each one lives (plan §11.5, §11.6).

A registry line says what a result answers and which chunk makes it. A line whose file is not there
is `not run yet`, and the page says so. `check --complete` fails while one is missing.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_experiments.final.errors import FinalError

REGISTRY = Path("evals/experiments/final/registry.json")
FORMAT = "final_registry/1"
RECORDED = "evals/experiments/recorded/"
READERS = frozenset({"experiment", "file"})
MEASURE_READERS = frozenset({"speed", "prompt"})
CHUNK = re.compile(r"^M\d+\.\d+$")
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
class Scenario:
    """One mandatory scenario of §11.5 and the suite file that is meant to hold it."""

    id: str
    milestone: str
    what: str
    suite: str | None


@dataclass(frozen=True)
class Registry:
    results: tuple[Expected, ...]
    measures: tuple[Expected, ...]
    scenarios: tuple[Scenario, ...]

    def named(self, name: str) -> Expected:
        return next(item for item in (*self.results, *self.measures) if item.id == name)

    def missing(self, root: Path) -> tuple[str, ...]:
        """The ids whose file is not there, in the order of the registry."""
        return tuple(
            item.id for item in (*self.results, *self.measures) if not (root / item.file).is_file()
        )


def load_registry(root: Path) -> Registry:
    """The registry of the checkout at `root`, every line checked."""
    path = root / REGISTRY
    try:
        value: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise FinalError("ERR_FINAL_REGISTRY", f"{REGISTRY} cannot be read") from error
    if not isinstance(value, dict) or value.get("format") != FORMAT:
        raise FinalError("ERR_FINAL_REGISTRY", f"{REGISTRY} has another format")
    results = tuple(_expected(item, RECORDED, READERS) for item in _lines(value, "results"))
    measures = tuple(
        _expected(item, "evals/experiments/final/", MEASURE_READERS)
        for item in _lines(value, "measures")
    )
    names = [item.id for item in (*results, *measures)]
    if len(set(names)) != len(names):
        raise FinalError("ERR_FINAL_REGISTRY", "a name is in the registry twice")
    scenarios = tuple(_scenario(item, results) for item in _lines(value, "scenarios"))
    return Registry(results, measures, scenarios)


def _lines(value: dict[str, Any], key: str) -> list[dict[str, Any]]:
    lines = value.get(key)
    if (
        not isinstance(lines, list)
        or not lines
        or not all(isinstance(item, dict) for item in lines)
    ):
        raise FinalError("ERR_FINAL_REGISTRY", f"the registry needs a list of {key}")
    return lines


def _expected(item: dict[str, Any], folder: str, readers: frozenset[str]) -> Expected:
    name, file, reader = item.get("id"), item.get("file"), item.get("reader")
    answers, chunk = item.get("answers"), item.get("chunk")
    if not isinstance(name, str) or not IDENTIFIER.match(name):
        raise FinalError("ERR_FINAL_REGISTRY", f"a name is not an identifier: {name!r}")
    if not isinstance(file, str) or not file.startswith(folder) or ".." in file.split("/"):
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: the file must lie in {folder}")
    if reader not in readers:
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: the reader {reader!r} is unknown")
    if not isinstance(answers, str) or len(answers) < 20:
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: say in words what it answers")
    if not isinstance(chunk, str) or not CHUNK.match(chunk):
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: the chunk must look like M8.4")
    return Expected(name, file, reader, answers, chunk)


def _scenario(item: dict[str, Any], results: tuple[Expected, ...]) -> Scenario:
    name, milestone, what, suite = (item.get(key) for key in ("id", "milestone", "what", "suite"))
    if not isinstance(name, str) or not SCENARIO.match(name):
        raise FinalError("ERR_FINAL_REGISTRY", f"a scenario name is not A1 to G9: {name!r}")
    if not isinstance(milestone, str) or not MILESTONE.match(milestone):
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: the milestone must look like M4")
    if not isinstance(what, str) or not what:
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: say what it is")
    if suite is not None and suite not in {result.id for result in results}:
        raise FinalError("ERR_FINAL_REGISTRY", f"{name}: the suite {suite} is not a result")
    return Scenario(name, milestone, what, suite)
