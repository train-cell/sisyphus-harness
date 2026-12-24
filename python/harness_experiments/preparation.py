"""The home with which every attempt of an experiment begins, when its settings ask for one.

Real runs of the program make it, once, after the registration and before the first attempt. What
they cost is a number of its own in the report, and no attempt counts it. Every attempt gets a copy.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.isolate import build_env
from harness_eval.arena.journal import write_atomically
from harness_protocol.canonical import canonical_json
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.account import money_of
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.registration import files_digest
from harness_experiments.settings import Experiment

PROGRAM = ROOT / "evals" / "experiments" / "prepare.ts"
FOLDER, MADE = "prepared", "prepared.json"
FAILURE = re.compile(r"^prepare: (ERR_[A-Z_]+: .*)$", re.MULTILINE)


@dataclass(frozen=True)
class Prepared:
    """`account` is what the report says about it."""

    home: Path
    account: Mapping[str, Any]


def prepare(
    experiment: Experiment,
    out: Path,
    base: Path,
    models: Mapping[str, Any],
    tell: Callable[[str], None],
) -> Prepared | None:
    wanted = experiment.values["prepare"]
    if wanted is None:
        return None
    folder = out / FOLDER
    home = folder / "home"
    made = _made(out / MADE)
    if made is not None:
        if made["home_sha256"] != _digest(home):
            raise ExperimentError(
                "ERR_EXPERIMENT_CHANGED",
                f"{experiment.id}: somebody has changed the home of the earlier work since it was "
                "made. Use a new folder",
            )
        return Prepared(home, made["account"])
    tell(f"{experiment.id}: the earlier work, for {wanted['what']}")
    # What a stop has left half done is made anew. Nothing was measured with it yet.
    remove_tree(folder)
    said = _run(experiment, folder, base)
    account = {
        "what": wanted["what"],
        "runs": int(said["runs"]),
        "finished": int(said["finished"]),
        "usd": money_of(said, models),
        "elapsed_ms": int(said["elapsed_ms"]),
    }
    write_atomically(out / MADE, canonical_json({"account": account, "home_sha256": _digest(home)}))
    return Prepared(home, account)


def _made(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        value = parse_strict(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict) or set(value) != {"account", "home_sha256"}:
            raise TypeError("not what was written")
    except (TypeError, UnicodeDecodeError, ContractError) as error:
        raise ExperimentError("ERR_EXPERIMENT_CHANGED", f"{path.name} cannot be read") from error
    return value


def _digest(home: Path) -> str:
    return files_digest((path for path in home.rglob("*") if path.is_file()), home)


def _run(experiment: Experiment, folder: Path, base: Path) -> Mapping[str, Any]:
    node = shutil.which("node")
    if node is None:
        raise ExperimentError("ERR_EXPERIMENT_TOOLS", "node is not installed")
    person = folder / "person"
    for name in ("home", "tmp"):
        (person / name).mkdir(parents=True)
    env = build_env(os.environ, root=person)
    here = experiment.folder.parent
    words = [node, str(PROGRAM), experiment.id, str(folder), "--base", str(base)]
    with subprocess.Popen(
        [*words, "--here", str(here)],
        env=env,
        cwd=person,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    ) as program:
        try:
            said, noted = program.communicate()
        except BaseException:
            # It ends its kernel and its played models by itself, so it gets the time for that.
            program.terminate()
            program.wait()
            raise
    if program.returncode != 0:
        failure = FAILURE.search(noted)
        why = failure.group(1) if failure else f"it ended with {program.returncode}"
        raise ExperimentError(
            "ERR_EXPERIMENT_RECORDING",
            f"{experiment.id}: the earlier work could not be done: {why[:300]}",
        )
    found: Mapping[str, Any] = json.loads(said.splitlines()[-1])["warm_up"]
    return found
