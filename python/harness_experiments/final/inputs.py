"""What the final report is built from, read once and checked (plan §11.5, §11.6).

Every result that the registry names is read with the reader of its kind: E1 to E5 with the reader
of the experiments, E6, G1 and Suite A with the reader of the pilot, and the speed and the prompt
size as their commands wrote them. A file that does not read, or that somebody has changed, stops
the build. A file that is not there is `not run yet`. Suite B (B1 to B4, and G2 with its silent
reader) is read with the reader `core`, of its own file.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from harness_eval.report.errors import ReportError
from harness_eval.report.recorded import FOLDER as RECORD_FOLDER
from harness_eval.report.recorded import Record
from harness_eval.report.recorded import load as load_record

from harness_experiments.errors import ExperimentError
from harness_experiments.final.errors import FinalError
from harness_experiments.final.pilots import Pilot, read_core, read_pilot
from harness_experiments.final.proofs import check_rows
from harness_experiments.final.registry import REGISTRY, Expected, Registry, load_registry
from harness_experiments.result import Result, load


@dataclass(frozen=True)
class Inputs:
    root: Path
    registry: Registry
    record: Record
    results: Mapping[str, Result] = field(default_factory=dict)
    pilots: Mapping[str, Pilot] = field(default_factory=dict)
    speed: Mapping[str, Any] | None = None
    prompt: str | None = None
    digests: Mapping[str, str] = field(default_factory=dict)

    def experiments(self) -> list[tuple[str, Result]]:
        """E1 to E5 as far as they are there, in the order of the registry."""
        return [
            (item.id, self.results[item.id])
            for item in self.registry.results
            if item.id in self.results
        ]


def digest_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_inputs(root: Path) -> Inputs:
    registry = load_registry(root)
    check_rows(root, registry.scenarios)
    results: dict[str, Result] = {}
    pilots: dict[str, Pilot] = {}
    for item in registry.results:
        path = root / item.file
        if not path.is_file():
            continue
        if item.reader == "pilot":
            pilots[item.id] = read_pilot(path, item.id)
        elif item.reader == "core":
            pilots[item.id] = read_core(path)
        else:
            results[item.id] = _experiment(path, item)
    speed, prompt = registry.named("local-speed"), registry.named("prompt-size")
    record = Path(RECORD_FOLDER) / "record.json"
    files = [item.file for item in (*registry.results, *registry.measures)]
    there = [name for name in files if (root / name).is_file()]
    return Inputs(
        root,
        registry,
        _arena(root),
        results,
        pilots,
        _json_object(root / speed.file, speed) if speed.file in there else None,
        _text(root / prompt.file, prompt) if prompt.file in there else None,
        {name: digest_of(root / name) for name in (*there, str(record), str(REGISTRY))},
    )


def _experiment(path: Path, item: Expected) -> Result:
    try:
        result = load(path)
    except ExperimentError as error:
        raise FinalError("ERR_FINAL_RESULT", f"{item.file}: {error.message}") from error
    if result.id != item.id:
        raise FinalError(
            "ERR_FINAL_RESULT", f"{item.file} holds {result.id}, the registry expects {item.id}"
        )
    return result


def _json_object(path: Path, item: Expected) -> dict[str, Any]:
    try:
        value: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is not readable JSON") from error
    if not isinstance(value, dict):
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is no JSON object")
    return value


def _text(path: Path, item: Expected) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is not text") from error


def _arena(root: Path) -> Record:
    try:
        return load_record(root / RECORD_FOLDER)
    except ReportError as error:
        raise FinalError("ERR_FINAL_RECORD", error.message) from error
