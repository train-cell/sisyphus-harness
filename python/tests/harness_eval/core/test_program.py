"""The judge as the program that the kernel starts, ended in the middle of its work. The checkout,
the steps and the wall are real."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.core.room import Change
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text
from tests.harness_eval.core.share import CODE, repair

OLD: Change = {CODE: text(share.FAULTY)}
# A whole check of this change needs more than a minute.
ENDS_S = 30.0
# It starts the judge, says its number and goes away when it is ended.
STARTS = """import subprocess, sys
with open(sys.argv[1], "rb") as question:
    judge = subprocess.Popen(sys.argv[2:], stdin=question, stdout=subprocess.DEVNULL)
print(judge.pid, flush=True)
judge.wait()
"""


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("program") / "installation", files=share.BASE)


def until(what: str, is_so: Callable[[], bool], limit_s: float) -> None:
    end = time.monotonic() + limit_s
    while not is_so():
        assert time.monotonic() < end, f"never: {what}"
        time.sleep(0.1)


def a_question(checkout: Checkout, scratch: Path) -> Path:
    """The two versions, as the kernel lays them out."""
    asked: dict[str, object] = {
        "kernel": str(checkout.kernel), "scratch": str(scratch), "limit_ms": 600_000,
    }  # fmt: skip
    for name, change in (("old", OLD), ("new", repair())):
        for path, file in change.items():
            place = scratch / name / path
            place.parent.mkdir(parents=True, exist_ok=True)
            assert file is not None
            place.write_bytes(file.data)
        asked[name] = {"folder": str(scratch / name), "paths": sorted(change)}
    (scratch / "question.json").write_text(json.dumps(asked), encoding="utf-8")
    return scratch / "question.json"


def works_in(room: Path) -> bool:
    """Whether a program behind the wall has this folder."""
    asked = ["/bin/ps", "-Awwo", "args="]
    listed = subprocess.run(asked, capture_output=True, text=True, errors="replace", check=True)
    return str(room) in listed.stdout


def is_there(number: int) -> bool:
    try:
        os.kill(number, 0)
    except ProcessLookupError:
        return False
    return True


@pytest.mark.parametrize("how", ["it is asked to end", "its kernel is gone"])
def test_a_judge_that_is_ended_takes_its_programs_and_its_folder_with_it(
    checkout: Checkout, tmp_path: Path, how: str
) -> None:
    question, room = a_question(checkout, tmp_path), tmp_path / "room"
    alone = checkout.root / "python/harness_eval/alone.py"
    words = [str(checkout.root / ".venv/bin/python"), "-I", "-S", "-B", str(alone)]
    starts = [sys.executable, "-c", STARTS, str(question), *words, "harness_eval.core"]
    with subprocess.Popen(starts, stdout=subprocess.PIPE, text=True) as kernel:
        try:
            assert kernel.stdout is not None
            judge = int(kernel.stdout.readline())
            until("the judge has begun a step", lambda: works_in(room), 60)
            if how == "its kernel is gone":
                kernel.kill()
            else:
                os.kill(judge, signal.SIGTERM)
            until("the judge has ended", lambda: not is_there(judge), ENDS_S)
        finally:
            kernel.kill()
    assert not room.exists()
    assert not works_in(room)
