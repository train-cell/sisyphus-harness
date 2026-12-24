"""A stop while a plugin is written (plan §10.1, H10): a real process, a real SIGKILL or SIGTERM,
a real kernel and a real model program. After a hard kill (SIGKILL) the trial is left in the
middle and the same growth goes on where it was; the model is asked once. After a graceful stop
(SIGTERM) the trial ends and counts toward the part's 24-hour cooldown (ERR_COOLDOWN). Nothing is
left running either way."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest
from harness_evolve.grow.grow import Grown, NoGrowth, grow_for
from harness_evolve.grow.plugin import ToolWriter
from harness_evolve.observe.cases import GAP
from tests.harness_evolve.grow.grow_support import ABLE, SMALL, Moved, two_gaps
from tests.harness_evolve.propose.propose_support import Desk, measured
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import kernel_binary

PYTHON_FOLDER = Path(__file__).parents[3]

# It counts how often it was asked, and answers a plugin text each time, as a model does.
ANSWERS = """
    import json, pathlib, sys
    from tests.harness_evolve.grow.grow_support import played_answer
    folder = pathlib.Path(sys.argv[1])
    asked = len(list(folder.glob("asked-*"))) + 1
    (folder / f"asked-{asked}").write_text(sys.stdin.read())
    print(json.dumps(played_answer(tokens=900 + asked)))
"""
# A model that never answers: it writes its pid, and waits to be stopped.
WAITS = """
    import os, pathlib, sys, time
    pathlib.Path(sys.argv[1]).write_text(str(os.getpid()))
    time.sleep(600)
"""
# The growth in a process of its own, which kills itself at one call of the kernel.
DIES = """
    import os, signal, sys
    from pathlib import Path
    from harness_evolve.clock import SystemClock
    from harness_evolve.grow.grow import grow_for
    from harness_evolve.observe import open_cases
    from harness_evolve.observe.cases import GAP
    from harness_protocol.client import KernelClient
    from tests.harness_evolve.grow.test_stop import counting_writer

    home, folder = Path(sys.argv[1]), Path(sys.argv[2])
    method, when, kernel = sys.argv[3], sys.argv[4], Path(sys.argv[5])

    class Line(KernelClient):
        def call(self, name, params=None, **more):
            here = name == method
            if here and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(name, params, **more)
            if here:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    clock = SystemClock()
    with Line.connect(home, "system") as system:
        case = next(one for one in open_cases(system, clock).cases if one.kind == GAP)
        grow_for(system, home, clock, case, writer=counting_writer(folder), kernel_bin=kernel)
"""


def counting_writer(folder: Path) -> ToolWriter:
    command = [sys.executable, "-c", textwrap.dedent(ANSWERS), str(folder)]
    return ToolWriter(command, SMALL, most_usd=0.0)


def killed(home: Path, folder: Path, method: str, when: str) -> None:
    """The growth in its own process, which SIGKILLs itself just before or just after `method`."""
    done = subprocess.run(
        [
            sys.executable,
            "-c",
            textwrap.dedent(DIES),
            str(home),
            str(folder),
            method,
            when,
            str(kernel_binary()),
        ],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        check=False,
        timeout=PATIENCE_S,
    )
    assert done.returncode == -signal.SIGKILL, done.stderr


def asked(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.glob("asked-*"))


def staged(made: Desk) -> list[str]:
    items = made.system.call("promotion.candidates", {"limit": 100})["items"]
    return [one["candidate"]["candidate_id"] for one in items]


def grow_now(made: Desk, folder: Path) -> Grown | NoGrowth:
    case = next(one for one in made.work.cases().cases if one.kind == GAP)
    return grow_for(
        made.system,
        made.home,
        made.clock,
        case,
        writer=counting_writer(folder),
        kernel_bin=kernel_binary(),
    )


@pytest.fixture
def ready(desk: Desk) -> Desk:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    return desk


@pytest.mark.parametrize(
    ("method", "when"),
    [
        ("guards.settle", "before"),
        ("guards.settle", "after"),
        ("store.stage_candidate", "before"),
        ("store.stage_candidate", "after"),
        ("promotion.propose", "before"),
    ],
)
def test_the_answer_that_was_there_is_the_one_that_counts(
    ready: Desk, tmp_path: Path, method: str, when: str
) -> None:
    killed(ready.home, tmp_path, method, when)
    outcome = grow_now(ready, tmp_path)
    assert isinstance(outcome, Grown), outcome
    assert asked(tmp_path) == ["asked-1"]
    assert staged(ready) == [outcome.candidate_id]


def test_sigterm_while_the_model_writes_ends_the_model_and_the_trial(
    moved: Moved, tmp_path: Path
) -> None:
    """A real `grow` process is stopped with SIGTERM while the model is still writing. Its exit code
    says it was stopped, and the model's program is gone. The stopped attempt counts as one attempt:
    the next one waits a day on the clock, and then the model is asked again."""
    made = moved.desk
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    pid_file = tmp_path / "pid"
    config = tmp_path / "writer.json"
    config.write_text(
        json.dumps(
            {
                "command": [sys.executable, "-c", textwrap.dedent(WAITS), str(pid_file)],
                "provider_id": SMALL.provider_id,
                "model_id": SMALL.model_id,
                "version": SMALL.version,
                "most_usd": 0.0,
            }
        )
    )
    grow_process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "harness_evolve.grow",
            "grow",
            "--app-home",
            str(made.home),
            "--writer",
            str(config),
            "--kernel-bin",
            str(kernel_binary()),
        ],
        cwd=PYTHON_FOLDER,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        model_pid = _wait_for_pid(pid_file)
        grow_process.send_signal(signal.SIGTERM)
        _, stderr = grow_process.communicate(timeout=PATIENCE_S)
        assert grow_process.returncode == 130, stderr
        assert "stopped" in stderr
        assert not _alive(model_pid), "the model's program is still running"
    finally:
        if grow_process.poll() is None:
            grow_process.kill()
    assert staged(made) == []
    # Nothing was written for the stopped attempt: the answer had not come, so there is no folder.
    assert not list((made.home / "candidates").glob("toolpack-grow-*"))
    again = tmp_path / "again"
    again.mkdir()
    waiting = grow_now(made, again)
    # The stopped attempt is a trial of the part: the kernel's ERR_COOLDOWN, said to the person.
    assert isinstance(waiting, NoGrowth) and waiting.code == "cooldown", waiting
    assert "ERR_COOLDOWN" in waiting.why and "24 hours" in waiting.why, waiting
    assert not (again / "asked-1").exists()
    moved.days(1)
    outcome = grow_now(made, again)
    assert isinstance(outcome, Grown), outcome
    assert asked(again) == ["asked-1"]
    assert staged(made) == [outcome.candidate_id]


def _wait_for_pid(path: Path) -> int:
    deadline = time.monotonic() + PATIENCE_S
    while time.monotonic() < deadline:
        if path.is_file() and path.read_text().strip():
            return int(path.read_text())
        time.sleep(0.05)
    raise AssertionError("the model's program did not start")


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True
