"""Adapters and the arms file. An arm is one way of running the task; the file lists them.

Each entry: `name`, `version` (required: the runner records it and refuses to mix versions),
`adapter` (one of ADAPTERS or `generic`), and for `generic` a `command` list and `stdin`
("prompt" or null). `permitted_route` is optional; a foreign arm needs it (see runner.check_gate).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness_eval.arena.adapters.base import (
    NOT_PERMITTED,
    Adapter,
    AdapterReport,
    Arm,
    incomplete,
    unknown_usage,
)
from harness_eval.arena.adapters.foreign import (
    AntigravityAdapter,
    ClaudeCodeAdapter,
    CodexAdapter,
    HermesAdapter,
    PiAdapter,
)
from harness_eval.arena.adapters.generic import GenericAdapter
from harness_eval.arena.adapters.ours import OursAdapter, OursAllOffAdapter
from harness_eval.arena.task import ArenaError

ADAPTERS: dict[str, type[Adapter]] = {
    "ours": OursAdapter,
    "ours-all-off": OursAllOffAdapter,
    "pi": PiAdapter,
    "hermes": HermesAdapter,
    "codex": CodexAdapter,
    "claude_code": ClaudeCodeAdapter,
    "antigravity": AntigravityAdapter,
}
ENTRY_FIELDS = frozenset({"name", "version", "adapter", "command", "stdin", "permitted_route"})
MAX_NAME = 64

__all__ = [
    "ADAPTERS",
    "NOT_PERMITTED",
    "Adapter",
    "AdapterReport",
    "Arm",
    "GenericAdapter",
    "incomplete",
    "load_arms",
    "unknown_usage",
]


def load_arms(path: Path) -> list[Arm]:
    """Every arm of the file, checked. A duplicate name, a missing version or an unknown adapter
    is an error; nothing is run from a file that is not fully valid."""
    try:
        entries: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ArenaError("ERR_ARMS_FILE", "the arms file is not readable JSON") from error
    if not isinstance(entries, list) or not entries:
        raise ArenaError("ERR_ARMS_FILE", "the arms file must be a non-empty list")
    arms: list[Arm] = []
    seen: set[str] = set()
    for entry in entries:
        arm = _arm(entry)
        if arm.name in seen:
            raise ArenaError("ERR_ARM_DUPLICATE", f"arm {arm.name} is listed twice")
        seen.add(arm.name)
        arms.append(arm)
    return arms


def _arm(entry: object) -> Arm:
    if not isinstance(entry, dict):
        raise ArenaError("ERR_ARMS_FILE", "each arm must be an object")
    unknown = sorted(set(entry) - ENTRY_FIELDS)
    if unknown:
        raise ArenaError("ERR_ARM_FIELD", f"unknown arm field: {unknown[0]}")
    name = entry.get("name")
    if not isinstance(name, str) or not 0 < len(name) <= MAX_NAME or not name.isprintable():
        raise ArenaError("ERR_ARM_NAME", "an arm needs a name of 1 to 64 printable characters")
    version = entry.get("version")
    if not isinstance(version, str) or not version.strip():
        raise ArenaError("ERR_ARM_VERSION_MISSING", f"arm {name} has no recorded version")
    route = entry.get("permitted_route")
    if route is not None and (not isinstance(route, str) or not route.strip()):
        raise ArenaError("ERR_ARM_FIELD", f"arm {name}: permitted_route must be a sentence")
    kind = entry.get("adapter")
    if kind == "generic":
        return Arm(name, version, _generic(name, entry), route)
    if kind not in ADAPTERS:
        raise ArenaError("ERR_ARM_ADAPTER_UNKNOWN", f"arm {name}: unknown adapter {kind!r}")
    if "command" in entry or "stdin" in entry:
        raise ArenaError("ERR_ARM_FIELD", f"arm {name}: command and stdin belong to generic only")
    return Arm(name, version, ADAPTERS[kind](), route)


def _generic(name: str, entry: dict[str, Any]) -> GenericAdapter:
    argv = entry.get("command")
    if (
        not isinstance(argv, list)
        or not argv
        or not all(isinstance(part, str) and part for part in argv)
    ):
        raise ArenaError("ERR_ARM_COMMAND", f"arm {name}: command must be a non-empty list")
    stdin = entry.get("stdin")
    if stdin not in ("prompt", None):
        raise ArenaError("ERR_ARM_FIELD", f'arm {name}: stdin must be "prompt" or null')
    return GenericAdapter(argv, stdin)
