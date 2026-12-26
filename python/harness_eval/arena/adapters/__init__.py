"""Adapters and the arms file. An arm is one way of running the task; the file lists them.

Each entry: `name`, `version` (required: it is recorded as stated, and versions are never mixed),
`adapter` (one of ADAPTERS or `generic`), `model_id` (required for a real agent), `local` (true for
a model on this computer, which is not billed), and for `generic` a `command` list, `stdin`
("prompt" or null) and `usage_dialect` (see generic.py). This harness itself (`ours` and
`ours-all-off`) needs `settings`, a folder with its settings (see ours.py). A foreign arm also needs
a `permitted_route` (see gate.py): an object with `terms_url`, `read_on` and `allows`.
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

from harness_eval.arena.adapters.base import (
    NOT_PERMITTED,
    Adapter,
    AdapterReport,
    Arm,
    Route,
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
from harness_eval.arena.adapters.ours import OursAdapter, OursAllOffAdapter, ours
from harness_eval.arena.errors import ArenaError
from harness_eval.usage import DIALECTS

FOREIGN: dict[str, type[Adapter]] = {
    "pi": PiAdapter,
    "hermes": HermesAdapter,
    "codex": CodexAdapter,
    "claude_code": ClaudeCodeAdapter,
    "antigravity": AntigravityAdapter,
}
OURS: dict[str, type[Adapter]] = {"ours": OursAdapter, "ours-all-off": OursAllOffAdapter}
ADAPTERS = OURS | FOREIGN
ENTRY_FIELDS = frozenset(
    {
        "name",
        "version",
        "adapter",
        "command",
        "stdin",
        "usage_dialect",
        "permitted_route",
        "model_id",
        "local",
        "settings",
    }
)
GENERIC_FIELDS = frozenset({"command", "stdin", "usage_dialect"})
ROUTE_FIELDS = frozenset({"terms_url", "read_on", "allows"})
# "name version" is the arm of an ArenaRun, which holds at most 128 characters.
MAX_NAME = 64
MAX_VERSION = 63
MAX_MODEL = 512

__all__ = [
    "ADAPTERS",
    "NOT_PERMITTED",
    "Adapter",
    "AdapterReport",
    "Arm",
    "GenericAdapter",
    "Route",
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
        arm = _arm(entry, path.parent)
        if arm.name in seen:
            raise ArenaError("ERR_ARM_DUPLICATE", f"arm {arm.name} is listed twice")
        seen.add(arm.name)
        arms.append(arm)
    return arms


def _arm(entry: object, base: Path) -> Arm:
    """`base` is the folder of the arms file."""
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
    if len(version) > MAX_VERSION or not version.isprintable():
        raise ArenaError("ERR_ARM_FIELD", f"arm {name}: version is one line of up to 63 characters")
    local = entry.get("local", False)
    if not isinstance(local, bool):
        raise ArenaError("ERR_ARM_FIELD", f"arm {name}: local must be true or false")
    kind = entry.get("adapter")
    model = entry.get("model_id", "unstated" if kind == "generic" else None)
    if not isinstance(model, str) or not 0 < len(model) <= MAX_MODEL or not model.isprintable():
        raise ArenaError("ERR_ARM_MODEL_MISSING", f"arm {name} needs the id of its model")
    if "settings" in entry and kind not in OURS:
        raise ArenaError("ERR_ARM_FIELD", f"arm {name}: settings belong to {', '.join(OURS)} only")
    if kind == "generic":
        adapter: Adapter = _generic(name, entry)
    elif isinstance(kind, str) and kind in ADAPTERS:
        if not GENERIC_FIELDS.isdisjoint(entry):
            fields = ", ".join(sorted(GENERIC_FIELDS))
            raise ArenaError("ERR_ARM_FIELD", f"arm {name}: {fields} belong to generic only")
        adapter = ours(kind, name, entry, base) if kind in OURS else ADAPTERS[kind]()
    else:
        raise ArenaError("ERR_ARM_ADAPTER_UNKNOWN", f"arm {name}: unknown adapter {kind!r}")
    return Arm(name, version, adapter, _route(name, entry.get("permitted_route")), model, local)


def _route(name: str, value: object) -> Route | None:
    """A route is the address of the terms, the day they were read and what they allow. A sentence
    alone proves nothing."""
    if value is None:
        return None
    refused = ArenaError(
        "ERR_ARM_ROUTE",
        f"arm {name}: permitted_route needs terms_url (https), read_on (YYYY-MM-DD) and allows",
    )
    if not isinstance(value, dict) or set(value) != ROUTE_FIELDS:
        raise refused
    terms_url, allows = value["terms_url"], value["allows"]
    if not isinstance(terms_url, str) or not isinstance(allows, str) or not allows.strip():
        raise refused
    if not terms_url.startswith("https://") or len(terms_url.split("/")[2]) < 3:
        raise refused
    try:
        read_on = date.fromisoformat(str(value["read_on"]))
    except ValueError as error:
        raise refused from error
    if read_on > date.today():
        raise refused
    return Route(terms_url, read_on, allows)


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
    dialect = entry.get("usage_dialect")
    if dialect is not None and dialect not in DIALECTS:
        raise ArenaError(
            "ERR_ARM_FIELD", f"arm {name}: usage_dialect is one of {', '.join(sorted(DIALECTS))}"
        )
    return GenericAdapter(argv, stdin, dialect)
