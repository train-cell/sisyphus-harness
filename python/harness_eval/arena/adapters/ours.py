"""This harness itself as an arm (plan §11.1, H12): its own command, with the model of the owner.

`evals/arena/ours.ts` starts it. It opens a kernel that ends with the attempt, sets the switches of
the arm, and gives the prompt to `run - --json`. What it prints is the output of that command: the
receipt, and beside it the last words of the model (`answer`), what the whole task has taken
(`task`), and what somebody else found who looked at the change (`second_look`).

The settings of the arm come from a folder of the owner. They are read once, at the start of the
run, and each attempt gets a copy. Nothing of the owner's own app home is read.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from pathlib import Path
from types import MappingProxyType
from typing import Any

from harness_protocol.decode import decode
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict
from harness_protocol.run_generated import ResultReceipt, Usage

import harness_eval
from harness_eval.arena.adapters.base import (
    Adapter,
    AdapterReport,
    UnreadableError,
    one_object,
)
from harness_eval.arena.errors import ArenaError
from harness_eval.usage.common import count_at

CHECKOUT = Path(str(harness_eval.__file__)).resolve().parents[2]
START = CHECKOUT / "evals" / "arena" / "ours.ts"
PROGRAM = CHECKOUT / "packages" / "cli" / "src" / "bin.ts"
ALL_OFF_FLAG = "--all-off"
# What may lie in the folder of the settings, and its place in the app home of an attempt.
MODELS = "models.json"
PLACES = {
    MODELS: "config/models.json",
    "limits.json": "config/limits.json",
    "flags.json": "arm/flags.json",
}
MAX_BYTES = 256 * 1024
# What `run --json` puts beside the receipt (`tell` in `packages/cli/src/work/attend.ts`). One that
# is missing here makes each attempt unreadable: `packages/cli/test/arena-reader.test.ts` looks.
BESIDE_THE_RECEIPT = ("answer", "task", "near_limits", "second_look")
TASK_FIELDS = frozenset({"runs", "turns", "tool_errors", "usage"})


def read_settings(name: str, folder: Path) -> dict[str, str]:
    """The files of the settings, by their place in the app home. Whether a model can work with
    them is asked before the first attempt; here only what may lie there at all is checked."""

    def refused(why: str) -> ArenaError:
        return ArenaError("ERR_ARM_SETTINGS", f"arm {name}: {why}")

    try:
        found = sorted(path.name for path in folder.iterdir())
    except OSError as error:
        raise refused(f"the folder of its settings cannot be read: {folder.name}") from error
    # A .DS_Store comes from macOS, whenever a person looks into a folder. No other name is said:
    # somebody may have put a key into it, and more than the person sees this.
    unknown = [one for one in found if one not in PLACES and one != ".DS_Store"]
    if unknown:
        more = f"and {len(unknown)} more lie there"
        raise refused(f"only {', '.join(PLACES)} belong into the folder of its settings, {more}")
    if MODELS not in found:
        raise refused(f"its settings have no {MODELS}")
    files: dict[str, str] = {}
    for file in sorted(PLACES.keys() & set(found)):
        path = folder / file
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
            raise refused(f"{file} is no plain file of at most {MAX_BYTES >> 10} KiB")
        try:
            text = path.read_text(encoding="utf-8")
            is_object = isinstance(parse_strict(text), dict)
        except (OSError, ValueError, ContractError) as error:
            raise refused(f"{file} is no JSON object with each name once") from error
        if not is_object:
            raise refused(f"{file} is no JSON object with each name once")
        files[PLACES[file]] = text
    return files


class OursAdapter(Adapter):
    name = "ours"
    prompts_on_input = True
    more: tuple[str, ...] = ()

    def __init__(self, model_id: str, local: bool, settings: Mapping[str, str]) -> None:
        self.words = ["--model", model_id, *(["--local"] if local else []), *self.more]
        self.home_files = MappingProxyType(dict(settings))

    def command(self, prompt: str) -> list[str]:
        return ["node", str(START), "work", *self.words]

    def check_command(self) -> list[str] | None:
        return ["node", str(START), "check", *self.words]

    def program_command(self) -> list[str] | None:
        return ["node", str(START), "program"]

    def version_command(self) -> list[str] | None:
        return ["node", str(PROGRAM), "--version"]

    def settings_sha256(self) -> str | None:
        text = json.dumps(dict(self.home_files), sort_keys=True, ensure_ascii=True)
        return hashlib.sha256(text.encode("ascii")).hexdigest()

    def read(self, stdout: str) -> AdapterReport:
        value = one_object(stdout, each_name_once=True)
        beside = {name: value.pop(name) for name in BESIDE_THE_RECEIPT if name in value}
        answer, task = beside.get("answer"), beside.get("task")
        if "answer" not in beside or not (answer is None or isinstance(answer, str)):
            raise UnreadableError("the output does not say what the model said at the end")
        if not isinstance(task, dict) or set(task) != TASK_FIELDS:
            raise UnreadableError("the output does not say what the whole task has taken")
        try:
            receipt = decode(ResultReceipt, value)
            usage = decode(Usage, task["usage"])
        except ContractError as error:
            raise UnreadableError(f"the output is not a ResultReceipt: {error}") from error
        if not count_at(task, "runs"):
            raise UnreadableError("the output does not say how many runs the whole task had")
        turns, tool_errors = count_at(task, "turns"), count_at(task, "tool_errors")
        unknown = [name for name in ("turns", "tool_errors") if task[name] is None]
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=turns,
            tool_errors=tool_errors,
            final_text=answer,
            notes=tuple(f"{name}: nobody knows them for the whole task" for name in unknown),
            error=_problem(receipt),
            human_corrections=len(receipt.corrections),
        )


def _problem(receipt: ResultReceipt) -> str | None:
    """Why the run did not succeed. Its tokens count all the same."""
    state = str(receipt.terminal_state)
    if state == "succeeded":
        return None
    why = receipt.state_reason
    return f"the run ended as {state}" + ("" if why is None else f" ({why})")


class OursAllOffAdapter(OursAdapter):
    """The baseline of every measurement (plan §4 rule 6): no switch, and nothing learned."""

    name = "ours-all-off"
    more = (ALL_OFF_FLAG,)


def ours(kind: str, name: str, entry: Mapping[str, Any], base: Path) -> Adapter:
    """The adapter of an entry. `settings` is a folder, seen from the folder of the arms file."""
    settings = entry.get("settings")
    if not isinstance(settings, str) or not settings:
        raise ArenaError("ERR_ARM_SETTINGS", f"arm {name} needs the folder with its settings")
    make = OursAllOffAdapter if kind == OursAllOffAdapter.name else OursAdapter
    files = read_settings(name, base / settings)
    return make(str(entry["model_id"]), entry.get("local") is True, files)
