"""The command as a person or a job starts it, with the open suites of this project. Only the model
is a played one, and the change that it is tried with cures nothing."""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import held_tokens
from tests.harness_evolve.prove.prove_support import (
    PYTHON_FOLDER,
    Bench,
    a_bench,
    attempts_in,
    codes,
)
from tests.harness_memory.memory_support import PATIENCE_S

EVALS = PYTHON_FOLDER.parent / "evals"


@pytest.fixture
def bench(tmp_path: Path) -> Iterator[Bench]:
    """The kernel of this checkout, whose gate reads the open suites of this project."""
    yield from a_bench(tmp_path, (EVALS / "dev", EVALS / "frozen"))


def started(bench: Bench, *more: str, given: Json | None = None) -> subprocess.Popen[str]:
    arm = bench.folder / "arm.json"
    arm.write_text(json.dumps(given or bench.arm()), encoding="utf-8")
    words = ("prove", "--app-home", str(bench.desk.home), "--candidate", bench.candidate_id)
    return subprocess.Popen(
        [sys.executable, "-m", "harness_evolve", *words, "--arm", str(arm), *more],
        cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )  # fmt: skip


def begun(bench: Bench, count: int) -> Path:
    """The folder of the trial, as soon as so many attempts have ended."""
    end = time.monotonic() + PATIENCE_S
    while True:
        assert time.monotonic() < end, "nothing has begun"
        found = list((bench.desk.home / "evals" / "trials").glob("*"))
        if found and len(attempts_in(found[0])) >= count:
            return found[0]
        time.sleep(0.1)


def test_the_command_tries_a_change_on_the_real_open_suites(bench: Bench) -> None:
    bench.does(cured_from=0.99)
    first = started(bench)
    folder = begun(bench, 5)
    first.send_signal(signal.SIGINT)
    _, problem = first.communicate(timeout=PATIENCE_S)
    assert (first.returncode, "goes on where it was" in problem) == (130, True), problem
    made = len(attempts_in(folder))
    assert held_tokens(bench.desk)[0] > 1_000_000

    again = started(bench)
    out, problem = again.communicate(timeout=3600)
    assert again.returncode == 0, problem
    said: Json = json.loads(out)
    assert (said["decision"]["decision"], codes(said, "failed")) == ("reject", {"REJECT_NOT_FIXED"})
    assert said["proposal"]["candidate"]["status"] == "rejected"
    # All 36 open tasks were done three times by the old version, and none of them twice.
    folder = bench.trial_folder()
    dev, frozen = (
        [line for line in attempts_in_one(folder, name) if not line["result"]["interrupted"]]
        for name in ("usual-regression-0", "usual-regression-1")
    )
    assert (len(dev), len(frozen)) == (3 * _tasks("dev"), 3 * _tasks("frozen"))
    assert made <= len(dev) + 1
    assert all(line["verdict"] == "solved" for line in [*dev, *frozen])
    assert held_tokens(bench.desk) == (0, 0)


def attempts_in_one(folder: Path, run: str) -> list[Json]:
    lines = (folder / run / "attempts.jsonl").read_text(encoding="utf-8").split("\n")[:-1]
    return [one for one in map(json.loads, lines) if one["event"] == "end"]


def _tasks(suite: str) -> int:
    return len(list((EVALS / suite / "tasks").iterdir()))


def test_what_is_wrong_is_said_before_anything_is_tried(bench: Bench) -> None:
    for words, code in (
        (("--critic", _file(bench, "critic.json", "{}")), "ERR_CRITIC"),
        (("--critic", _file(bench, "critic.json", "[]")), "ERR_CRITIC"),
        (("--prices", str(bench.folder / "nowhere.json")), "nowhere.json"),
    ):
        done = started(bench, *words)
        _, problem = done.communicate(timeout=PATIENCE_S)
        assert (done.returncode, code in problem) == (1, True), problem
    whole = bench.arm()
    without = {**whole, "command": [word for word in whole["command"] if "{part}" not in word]}
    done = started(bench, given=without)
    _, problem = done.communicate(timeout=PATIENCE_S)
    assert (done.returncode, "ERR_ARM" in problem) == (1, True), problem
    assert not (bench.desk.home / "evals" / "trials").exists()


def _file(bench: Bench, name: str, text: str) -> str:
    place = bench.folder / name
    place.write_text(text, encoding="utf-8")
    return str(place)
