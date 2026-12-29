"""Stored results of a scenario: one file with its own digest, and with the digest of everything
that was written down before the first run. A changed number is found, and so is a changed
question."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.journal import write_atomically
from harness_protocol.canonical import canonical_json, canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError

DIGEST: Final = "result_sha256"
STATUS: Final = "tested-isolated"
type Json = dict[str, Any]
# One digest, or one for each part by its name.
type Settings = str | Mapping[str, str]


def save(place: Path, form: str, settings: Settings, parts: Mapping[str, Json]) -> None:
    value: Json = {"format": form, "status": STATUS, "settings": settings, "parts": dict(parts)}
    whole = {**value, DIGEST: canonical_sha256(value)}
    place.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(place, canonical_json(whole) + "\n")


def load(place: Path, form: str, settings: Settings) -> dict[str, Json]:
    try:
        value: Any = parse_strict(place.read_text(encoding="utf-8"), 16 << 20)
    except FileNotFoundError:
        raise ExperimentError("ERR_RECORD", f"{place.name} is not stored yet") from None
    except (OSError, UnicodeDecodeError, ContractError) as problem:
        raise ExperimentError("ERR_RECORD", f"{place.name} cannot be read") from problem
    said = value.pop(DIGEST, None) if isinstance(value, dict) else None
    if said is None or said != canonical_sha256(value) or value.get("format") != form:
        raise ExperimentError("ERR_RECORD", f"{place.name} was changed after it was written")
    if value["settings"] != settings:
        raise ExperimentError(
            "ERR_RECORD",
            f"the cases are others since {place.name} was written: "
            f"run {_changed(value['settings'], settings)} again",
        )
    parts: dict[str, Json] = value["parts"]
    return parts


def _changed(then: Any, now: Settings) -> str:
    """What has to be run again: the parts whose own digest is another one, where each has its
    own."""
    if isinstance(now, str) or not isinstance(then, dict):
        return "it"
    return ", ".join(
        name for name in sorted(now.keys() | then.keys()) if then.get(name) != now.get(name)
    )
