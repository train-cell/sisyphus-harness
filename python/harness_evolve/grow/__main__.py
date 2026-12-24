"""`python -m harness_evolve.grow grow --app-home HOME --writer FILE [--inventory FILE] [WORDS]`

Grows one new plugin for a gap that stays, or for the words of the owner (`/grow ...`), and prints
what came of it as JSON. The steps are: the switches of growth, the look for what already exists,
the least powerful kind, the trial and its money, the text of the model, the kit, the store, and the
kernel's proposal. Nothing in use changes: the plugin waits for a person.

The words of the owner are not on the command line of the process list: like the arena, the
program starts itself again with its arguments through a pipe. After Ctrl-C or SIGTERM the trial is
ended and the model's program is stopped, the exit code is 130, and nothing is left running.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Final

from harness_memory.long_command import begin
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.grow import (
    Grown,
    NoGrowth,
    Outcome,
    case_of_wish,
    gap_case_named,
    grow_for,
    open_gaps,
    restore_organ,
)
from harness_evolve.grow.look import GUIDES, Inventory, Named, guides_in
from harness_evolve.grow.plugin import ToolWriter
from harness_evolve.grow.trigger import wish_of
from harness_evolve.propose.writer import Model

COMMAND: Final = "grow"
RESTORE: Final = "restore"
KERNEL_ENV: Final = "HARNESS_KERNEL_BIN"


def _options(arguments: Sequence[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve.grow", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    command = commands.add_parser(COMMAND)
    command.add_argument("--app-home", type=Path, required=True)
    command.add_argument("--writer", type=Path, required=True, help="the program of the model")
    command.add_argument("--inventory", type=Path, help="the tools, commands and flags as JSON")
    command.add_argument("--kernel-bin", type=Path, help=f"the kernel, or set {KERNEL_ENV}")
    command.add_argument("words", nargs="*", help="what the owner asked for, if anything")
    restore = commands.add_parser(RESTORE, help="the owner's yes to put an archived plugin back")
    restore.add_argument("--app-home", type=Path, required=True)
    restore.add_argument("artifact_id", help="the plugin that the proposal named")
    return options.parse_args(list(arguments) if arguments is not None else None)


def main(arguments: list[str] | None = None) -> int:
    given = _options(arguments)
    try:
        found = _restored(given) if given.command == RESTORE else _grown_by_command(given)
    except (EvolveFailure, KernelError) as failure:
        print(f"grow: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"grow: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print(
            "grow: stopped. The part waits 24 hours before its next attempt, and a stopped "
            "attempt counts as one (ERR_COOLDOWN) · σταμάτησε. Το κομμάτι περιμένει 24 ώρες",
            file=sys.stderr,
        )
        return 130
    print(json.dumps(found, ensure_ascii=False, indent=2))
    return 0


def _grown(system: KernelClient, given: argparse.Namespace) -> dict[str, Any]:
    clock = SystemClock()
    words = " ".join(given.words).strip()
    if words:
        found = wish_of(f"/grow {words}")
        if found is None:
            raise EvolveFailure("ERR_WISH", "the words of the owner are empty")
        # The words name an open gap of the owner's runs when they can; else the wish has no task.
        case = gap_case_named(system, clock, words, found.language) or case_of_wish(found)
    else:
        ready = open_gaps(system, clock)
        if not ready:
            raise EvolveFailure("ERR_NO_GAP", "no gap has stayed long enough to grow for")
        case = ready[0]
    outcome = grow_for(
        system,
        given.app_home,
        clock,
        case,
        writer=_writer(given.writer),
        kernel_bin=_kernel_bin(given.kernel_bin),
        wish=words,
        inventory=_inventory(given.inventory),
        progress=_step,
    )
    return _said(outcome)


def _step(text: str) -> None:
    """One step, on standard error as it happens. The result on standard output stays one JSON."""
    print(text, file=sys.stderr, flush=True)


def _grown_by_command(given: argparse.Namespace) -> dict[str, Any]:
    with KernelClient.connect(given.app_home, "system") as system:
        return _grown(system, given)


def _restored(given: argparse.Namespace) -> dict[str, Any]:
    """The owner's yes: the kernel's store puts the archived plugin back (plan §12). The owner's
    connection is the person's own; nothing of the program decides it."""
    with KernelClient.connect(given.app_home, "owner") as owner:
        answer = restore_organ(owner, given.artifact_id)
    return {
        "outcome": "restored",
        "artifact_id": answer["artifact_id"],
        "live": answer["restored"] is True,
        "text": (
            f"restored: {answer['artifact_id']} is live again · "
            f"επαναφέρθηκε: {answer['artifact_id']} είναι ξανά σε χρήση"
        ),
    }


def _said(outcome: Outcome) -> dict[str, Any]:
    if isinstance(outcome, Grown):
        return {
            "outcome": "staged",
            "candidate_id": outcome.candidate_id,
            "artifact_id": outcome.artifact_id,
            "sha256": outcome.sha256,
            "trial_id": outcome.trial_id,
            "kit": {
                "passed": outcome.judged.passed,
                "negative_total": outcome.judged.negative_total,
                "negative_refused": outcome.judged.negative_refused,
                "positive_accepted": outcome.judged.positive_accepted,
            },
            "in_use": False,
        }
    assert isinstance(outcome, NoGrowth)
    found = outcome.looked.hit if outcome.looked is not None else None
    return {
        "outcome": "none",
        "code": outcome.code,
        "why": outcome.why,
        "found": None
        if found is None
        else {"kind": found.kind, "name": found.name, "action": found.action},
        "in_use": False,
    }


def _writer(path: Path) -> ToolWriter:
    """The program of the model and the model it is. The file is JSON: `command` (a list of words),
    `provider_id`, `model_id`, `version`, and optionally `quantization` and `most_usd`."""
    told = _object(path, "ERR_WRITER", "names no program and no model")
    try:
        command, most_usd = told.pop("command"), told.pop("most_usd", None)
        model = Model(**told)
    except (KeyError, TypeError):
        raise EvolveFailure(
            "ERR_WRITER", "wanted: command, provider_id, model_id, version"
        ) from None
    is_command = isinstance(command, list) and command and all(isinstance(w, str) for w in command)
    is_named = all(isinstance(one, str) and one for one in (model.model_id, model.version))
    is_price = most_usd is None or (type(most_usd) in (int, float) and 0 <= most_usd < math.inf)
    if not (is_command and is_named and is_price):
        raise EvolveFailure("ERR_WRITER", "a word of the program or of the model is missing")
    return ToolWriter(command, model, most_usd=most_usd)


def _inventory(path: Path | None) -> Inventory:
    """The tools, commands and flags of the program, and the guides that are read here."""
    guides = guides_in(GUIDES)
    if path is None:
        return Inventory(guides=guides)
    told = _object(path, "ERR_INVENTORY", "is no inventory")
    return Inventory(
        tools=_named(told, "tools"),
        commands=_named(told, "commands"),
        flags=_named(told, "flags"),
        guides=guides,
    )


def _named(told: dict[str, Any], key: str) -> tuple[Named, ...]:
    rows = told.get(key, [])
    if not isinstance(rows, list) or not all(
        isinstance(row, dict) and isinstance(row.get("name"), str) for row in rows
    ):
        raise EvolveFailure("ERR_INVENTORY", f"{key} is no list of named things")
    return tuple(Named(str(row["name"]), str(row.get("summary", ""))) for row in rows)


def _kernel_bin(value: Path | None) -> Path:
    found = value or (Path(os.environ[KERNEL_ENV]) if os.environ.get(KERNEL_ENV) else None)
    if found is None or not found.is_file():
        raise EvolveFailure(
            "ERR_KERNEL_BIN", f"say where the kernel is: --kernel-bin or {KERNEL_ENV}"
        )
    return found


def _object(path: Path, code: str, why: str) -> dict[str, Any]:
    try:
        told = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise EvolveFailure(code, f"{path.name} is not readable JSON") from None
    if not isinstance(told, dict):
        raise EvolveFailure(code, f"{path.name} {why}")
    return told


if __name__ == "__main__":
    begin("harness_evolve.grow", (COMMAND,), main)
