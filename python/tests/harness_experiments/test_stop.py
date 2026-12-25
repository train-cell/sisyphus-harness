"""A run that is stopped goes on with the same command, and nothing of it stays at work (plan
§11.4). The runner is the real command as a process of its own, and a stop is a real signal:
SIGKILL, or the ones of Ctrl-C and of a program that ends it."""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.kernel import short_base
from harness_experiments.result import RESULT_FILE
from harness_experiments.run import Bench
from tests.harness_experiments.lab import Lab, at_work

LONG_S = 240.0


def _start(lab: Lab, out: Path) -> subprocess.Popen[str]:
    command = [sys.executable, "-m", "harness_experiments", "run", "e1", "--quick"]
    return subprocess.Popen(
        [*command, "--here", str(lab.root), "--out", str(out)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def _until(what: Callable[[], bool], why: str) -> None:
    end = time.monotonic() + LONG_S
    while not what():
        assert time.monotonic() < end, why
        time.sleep(0.02)


def _finish(program: subprocess.Popen[str]) -> tuple[int, dict[str, Any] | None, str]:
    said, noted = program.communicate(timeout=LONG_S)
    return program.returncode, json.loads(said) if said else None, noted


def _in_the_earlier_work(out: Path) -> bool:
    return any((out / "e1" / "prepared" / "work").glob("question-2"))


def _in_the_main_run(out: Path) -> bool:
    # The first attempt of the main run is over, and the second one is at work.
    journal = out / "e1" / "main" / "attempts.jsonl"
    return journal.is_file() and journal.read_text(encoding="utf-8").count('"event": "start"') == 2


@pytest.mark.parametrize("moment", [_in_the_earlier_work, _in_the_main_run])
def test_a_runner_that_is_killed_leaves_nothing_at_work_and_the_same_command_goes_on(
    tmp_path: Path, moment: Callable[[Path], bool]
) -> None:
    lab = Lab(tmp_path)
    lab.add_earlier_work(3)
    lab.write_down()
    out = tmp_path / "out"
    base = short_base(Bench(out / "e1", print).token)
    first = _start(lab, out)
    _until(lambda: moment(out) or first.poll() is not None, "the moment never came")
    assert first.poll() is None, first.communicate()
    first.send_signal(signal.SIGKILL)
    assert first.wait() == -signal.SIGKILL
    first.communicate()
    assert not (out / "e1" / RESULT_FILE).exists()
    registered = (out / "e1" / "registered.json").read_bytes()
    # Kernels, played models and arms have the name of this place in their command line.
    _until(lambda: not at_work(base.name), "something is still at work")

    exit_code, said, noted = _finish(_start(lab, out))
    assert exit_code == 0, noted
    assert said is not None
    (done,) = said["experiments"]
    assert [arm["solved"] for arm in done["arms"]] == [1, 1, 1]
    assert done["preparation"]["runs"] == 3
    # It is still the first registration, and the short names are gone.
    assert (out / "e1" / "registered.json").read_bytes() == registered
    assert not base.exists()


@pytest.mark.parametrize("moment", [_in_the_earlier_work, _in_the_main_run])
def test_a_stop_from_the_keyboard_and_from_a_program_at_once_still_ends_everything(
    tmp_path: Path, moment: Callable[[Path], bool]
) -> None:
    """At a terminal Ctrl-C reaches every program, and the command line stops its helpers itself.
    The second signal must not break off what the first one has begun to clean."""
    lab = Lab(tmp_path)
    lab.add_earlier_work(3)
    lab.write_down()
    out = tmp_path / "out"
    base = short_base(Bench(out / "e1", print).token)
    first = _start(lab, out)
    _until(
        lambda: (moment(out) and bool(at_work(base.name))) or first.poll() is not None,
        "the moment never came",
    )
    assert first.poll() is None, first.communicate()
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGINT):
        first.send_signal(number)
        time.sleep(0.02)
    exit_code, said, noted = _finish(first)
    assert (exit_code, said) == (130, None), noted
    assert "ERR_INTERRUPTED" in noted
    assert "Traceback" not in noted
    # Nothing has to be waited for: the runner ends after everything that it has started.
    assert at_work(base.name) == []
    assert not base.exists()

    exit_code, said, noted = _finish(_start(lab, out))
    assert exit_code == 0, noted
    assert said is not None
    assert [arm["solved"] for arm in said["experiments"][0]["arms"]] == [1, 1, 1]


def test_a_second_runner_in_the_same_folder_is_refused_and_disturbs_nothing(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    out = tmp_path / "out"
    first = _start(lab, out)
    _until(lambda: _in_the_main_run(out) or first.poll() is not None, "the moment never came")
    exit_code, said, noted = _finish(_start(lab, out))
    assert (exit_code, said) == (2, None)
    assert "ERR_RUN_BUSY" in noted
    # It was refused before it did anything.
    assert "registered" not in noted
    exit_code, said, noted = _finish(first)
    assert exit_code == 0, noted
    assert said is not None
    assert [arm["attempts"] for arm in said["experiments"][0]["arms"]] == [1, 1, 1]
