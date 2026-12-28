"""Whether the wrong inputs of a pack mean something (plan §11.5 G1, "ten meaningful negative
tests"). A test means something when a program that is wrong does not pass it.

Each check of the played program stands on a line of its own, with its name behind it. So for each
check there is a program that is right but for this one: the same pack without that line. The kit
judges every one of them, as it judged the pack, and names the inputs that were not refused as they
have to be. An input that no wrong program stumbles over tests nothing.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.cleanup import remove_tree
from harness_evolve.grow.battery import OURS
from harness_evolve.grow.plugin import CASES, ENTRY

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.gaps import FOLDER
from harness_experiments.pilot.person import Json, node

KIT: Final = ROOT / "packages" / "organ-sdk" / "src" / "cli.ts"
ASK: Final = FOLDER / "ask.mjs"
# A check of the program, with its name at the end of the line.
CHECK: Final = re.compile(r"^ *need\(.*; // ([a-z-]+)$", re.MULTILINE)
# What the kit says about the inputs of a program that did not refuse them as it has to.
MISSED: Final = re.compile(r"^not refused as stated: ([^;]*); ")
MOST_SHOWN: Final = 60

type Once = Callable[[str, Callable[[], Any]], Any]


def checks_in(entry: str) -> list[str]:
    return CHECK.findall(entry)


def without(entry: str, check: str) -> str:
    lines = entry.splitlines(keepends=True)
    left = [line for line in lines if not line.rstrip().endswith(f"; // {check}")]
    if len(left) != len(lines) - 1:
        raise ExperimentError("ERR_PILOT_STORY", f"the program has no one line for {check!r}")
    return "".join(left)


def tested(version: Path, scratch: Path, binary: Path, once: Once) -> Json:
    """Every wrong input of the pack, with a wrong program that does not pass it. `version` is the
    pack as the store keeps it, and `once` keeps what the kit has said, so a stop loses little."""
    entry = (version / ENTRY).read_text(encoding="utf-8")
    negative = json.loads((version / CASES).read_text(encoding="utf-8"))["negative"]
    missed: dict[str, list[str]] = {}
    says: dict[str, list[Json]] = {}
    for check in checks_in(entry):
        folder = scratch / check

        def judge(check: str = check, folder: Path = folder) -> Json:
            _lay(version, folder, without(entry, check))
            told = _judged(folder, scratch / f"{check}.json", binary)
            inputs = [one["input"] for one in negative]
            return {"missed": told, "says": asked(folder / ENTRY, inputs)}

        found = once(f"without-{check}", judge)
        missed[check], says[check] = found["missed"], found["says"]
    return {
        "wrong_programs": {check: len(names) for check, names in missed.items()},
        "cases": [_case(one, at, missed, says) for at, one in enumerate(negative)],
    }


def _case(
    one: Json, at: int, missed: Mapping[str, Sequence[str]], says: Mapping[str, Sequence[Json]]
) -> Json:
    name = one["case_id"]
    check = next((check for check, names in missed.items() if name in names), None)
    given = json.dumps(one["input"], ensure_ascii=False)
    return {
        "id": name,
        "by": "us" if name.startswith(OURS) else "the model",
        "input": given if len(given) <= MOST_SHOWN else f"{given[: MOST_SHOWN - 1]}…",
        "refuse": one["refuse"],
        "without": check,
        "then": None if check is None else says[check][at],
    }


def _lay(version: Path, folder: Path, entry: str) -> None:
    # A stop can have left a half one.
    remove_tree(folder)
    folder.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(version, folder)
    # The store keeps its files so that nobody writes into them.
    folder.chmod(0o700)
    (folder / ENTRY).chmod(0o600)
    (folder / ENTRY).write_text(entry, encoding="utf-8")


def _judged(folder: Path, report: Path, binary: Path) -> list[str]:
    """The inputs that the kit has found. A wrong program that passes has none."""
    done = subprocess.run(
        [node(), str(KIT), "check", str(folder), "--out", str(report)],
        cwd=ROOT,
        env={**os.environ, "HARNESS_KERNEL_BIN": str(binary)},
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode not in (0, 1):
        raise ExperimentError("ERR_PILOT_KIT", done.stderr.strip()[-600:])
    checks = json.loads(report.read_text(encoding="utf-8"))["checks"]
    [battery] = [one for one in checks if one["id"] == "negative_battery"]
    if battery["ok"]:
        return []
    found = MISSED.match(battery["detail"])
    if found is None:
        raise ExperimentError("ERR_PILOT_KIT", f"the kit says: {battery['detail'][:300]}")
    return found[1].split(", ")


def asked(entry: Path, inputs: Sequence[Any]) -> list[Json]:
    done = subprocess.run(
        [node(), str(ASK), str(entry)],
        input=json.dumps(inputs),
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0:
        raise ExperimentError("ERR_PILOT_KIT", done.stderr.strip()[-600:])
    said: list[Json] = json.loads(done.stdout)
    return said
