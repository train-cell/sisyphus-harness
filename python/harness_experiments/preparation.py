"""The home with which every attempt of an experiment begins, when its settings ask for one.

Real runs of the program make it, once, after the registration and before the first attempt. What
they cost is a number of its own in the report, and no attempt counts it. Every attempt gets a copy.
A model of the person does them one by one, because each has to fit into the budget, and the ones
that are done stay after a stop.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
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
from harness_experiments.live import (
    EARLIER_WORK,
    USED,
    Purse,
    amount_in,
    earlier_work,
    tasks_before,
)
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
    purse: Purse | None = None,
) -> Prepared | None:
    """`purse` holds the budget when a model of the person does the work."""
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
    if purse is None:
        # What a stop has left half done is made anew. Nothing was measured with it yet.
        remove_tree(folder)
        said = _run(experiment, folder, base)
        numbers = {
            "runs": int(said["runs"]),
            "finished": int(said["finished"]),
            "usd": money_of(said, models),
            "elapsed_ms": int(said["elapsed_ms"]),
        }
    else:
        numbers = _one_by_one(experiment, folder, base, purse)
    account = {"what": wanted["what"], **numbers}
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


def _one_by_one(experiment: Experiment, folder: Path, base: Path, purse: Purse) -> dict[str, Any]:
    """Each task is written down before it begins, so nothing that was used is ever forgotten."""
    out, live = folder.parent, purse.live
    if not earlier_work(out):
        remove_tree(folder)

    def note(**line: Any) -> None:
        with (out / EARLIER_WORK).open("a", encoding="utf-8") as file:
            file.write(json.dumps(line) + "\n")
            file.flush()
            os.fsync(file.fileno())

    done = {run["number"] for run in earlier_work(out).values() if run["finished"] is not None}
    for number in range(1, tasks_before(experiment) + 1):
        if number in done:
            continue
        if purse.stops() is not None and purse.why is not None:
            raise ExperimentError(purse.why[0], f"{experiment.id}: {purse.why[1]}")
        note(event="begin", number=number)
        began = time.monotonic()
        code, said, noted = _start(
            experiment, folder, base, "--live", str(live.folder), "--only", str(number)
        )
        used = amount_in([line for line in noted.splitlines() if line.startswith(USED)])
        finished = (
            None if code != 0 else int(json.loads(said.splitlines()[-1])["warm_up"]["finished"])
        )
        note(
            event="end",
            number=number,
            used=None if used is None else asdict(used),
            ms=round((time.monotonic() - began) * 1000),
            finished=finished,
        )
        if code != 0:
            raise ExperimentError(
                "ERR_EXPERIMENT_BROKE_OFF",
                f"{experiment.id}: {_why(code, noted)}. The same command goes on when that is "
                "repaired",
            )
    runs = earlier_work(out).values()
    known = [None if run["used"] is None else float(run["used"]["usd"]) for run in runs]
    return {
        "runs": len(runs),
        "finished": sum(int(run["finished"] or 0) for run in runs),
        "usd": None if None in known else sum(cost for cost in known if cost is not None),
        "elapsed_ms": sum(int(run["ms"]) for run in runs),
    }


def _run(experiment: Experiment, folder: Path, base: Path) -> Mapping[str, Any]:
    code, said, noted = _start(experiment, folder, base)
    if code != 0:
        raise ExperimentError(
            "ERR_EXPERIMENT_RECORDING",
            f"{experiment.id}: the earlier work could not be done: {_why(code, noted)}",
        )
    found: Mapping[str, Any] = json.loads(said.splitlines()[-1])["warm_up"]
    return found


def _why(code: int, noted: str) -> str:
    failure = FAILURE.search(noted)
    return (failure.group(1) if failure else f"it ended with {code}")[:300]


def _start(experiment: Experiment, folder: Path, base: Path, *more: str) -> tuple[int, str, str]:
    node = shutil.which("node")
    if node is None:
        raise ExperimentError("ERR_EXPERIMENT_TOOLS", "node is not installed")
    person = folder / "person"
    for name in ("home", "tmp"):
        (person / name).mkdir(parents=True, exist_ok=True)
    env = build_env(os.environ, root=person)
    here = experiment.folder.parent
    words = [node, str(PROGRAM), experiment.id, str(folder), "--base", str(base)]
    with subprocess.Popen(
        [*words, "--here", str(here), *more],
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
    return program.returncode, said, noted
