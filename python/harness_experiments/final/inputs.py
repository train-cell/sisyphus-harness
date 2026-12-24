"""What the final report is built from, read once and checked (plan §11.5, §11.6).

Every result that the registry names is read with the reader of its kind: an experiment result with
the reader of the experiments (its digest, its id and its attempts are checked), a suite file as
JSON only (its numbers are not read until its own chunk says how), and the speed and the prompt
size as they were written by their commands. A file that does not read stops the build. A file that
is not there is `not run yet`.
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
from harness_experiments.final.registry import Expected, Registry, load_registry
from harness_experiments.result import Result, load

REGISTRY_FILE = Path("evals/experiments/final/registry.json")


@dataclass(frozen=True)
class SuiteFile:
    """A suite file that is there. Its numbers are not read here yet; its digest and its declared
    format and status are."""

    sha256: str
    format: str | None
    status: str | None


@dataclass(frozen=True)
class Inputs:
    root: Path
    registry: Registry
    results: Mapping[str, Result] = field(default_factory=dict)
    suites: Mapping[str, SuiteFile] = field(default_factory=dict)
    record: Record | None = None
    speed: Mapping[str, Any] | None = None
    prompt: str | None = None
    digests: Mapping[str, str] = field(default_factory=dict)

    def present(self, name: str) -> bool:
        return name in self.results or name in self.suites


def digest_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_inputs(root: Path) -> Inputs:
    registry = load_registry(root)
    results: dict[str, Result] = {}
    suites: dict[str, SuiteFile] = {}
    digests: dict[str, str] = {}
    for item in registry.results:
        path = root / item.file
        if not path.is_file():
            continue
        digests[item.file] = digest_of(path)
        if item.reader == "experiment":
            results[item.id] = _experiment(path, item)
        else:
            suites[item.id] = _suite_file(path, item)
    speed = _measure(root, registry, "local-speed", digests)
    prompt = _measure_text(root, registry, "prompt-size", digests)
    record = _arena(root)
    digests[str(RECORD_FOLDER / "record.json")] = digest_of(root / RECORD_FOLDER / "record.json")
    digests[str(REGISTRY_FILE)] = digest_of(root / REGISTRY_FILE)
    return Inputs(root, registry, results, suites, record, speed, prompt, digests)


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


def _suite_file(path: Path, item: Expected) -> SuiteFile:
    value = _json_object(path, item)
    found_format, status = value.get("format"), value.get("status")
    return SuiteFile(
        digest_of(path),
        found_format if isinstance(found_format, str) else None,
        status if isinstance(status, str) else None,
    )


def _json_object(path: Path, item: Expected) -> dict[str, Any]:
    try:
        value: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is not readable JSON") from error
    if not isinstance(value, dict):
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is no JSON object")
    return value


def _measure(
    root: Path, registry: Registry, name: str, digests: dict[str, str]
) -> Mapping[str, Any] | None:
    item = registry.named(name)
    path = root / item.file
    if not path.is_file():
        return None
    digests[item.file] = digest_of(path)
    return _json_object(path, item)


def _measure_text(root: Path, registry: Registry, name: str, digests: dict[str, str]) -> str | None:
    item = registry.named(name)
    path = root / item.file
    if not path.is_file():
        return None
    digests[item.file] = digest_of(path)
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise FinalError("ERR_FINAL_RESULT", f"{item.file} is not text") from error


def _arena(root: Path) -> Record:
    try:
        return load_record(root / RECORD_FOLDER)
    except ReportError as error:
        raise FinalError("ERR_FINAL_RECORD", error.message) from error
