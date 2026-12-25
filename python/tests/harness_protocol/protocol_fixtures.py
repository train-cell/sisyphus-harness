"""Helpers for the protocol tests: where the schemas and their examples are, and how to read them.

The examples root is `HARNESS_CONTRACTS_ROOT` when set, else the `schemas/` folder of the
repository.
When that folder has no examples the tests fail with a message that says so; they never pass on
zero files.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]


def contracts_root() -> Path:
    return Path(os.environ.get("HARNESS_CONTRACTS_ROOT", REPO / "schemas"))


def load_example(path: Path) -> dict[str, object]:
    data: dict[str, object] = json.loads(path.read_text(encoding="utf-8"))
    return data


def example_value(data: dict[str, object]) -> object:
    """The JSON value of an example. A text is read with the strict reader, so its errors surface
    here."""
    from harness_protocol.reader import DEFAULT_MAX_BYTES, parse_strict

    if "text" in data:
        text = data["text"]
        limit = data.get("max_bytes", DEFAULT_MAX_BYTES)
        assert isinstance(text, str)
        assert isinstance(limit, int)
        return parse_strict(text, limit)
    return data["value"]
