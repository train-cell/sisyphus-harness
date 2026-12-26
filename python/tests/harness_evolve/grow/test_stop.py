"""A stop at any place of a growth (plan §10.1, H10): real processes, a real SIGKILL or SIGTERM, a
real kernel and a real program in the place of the model (stands in: the model, which is outside of
us). The same command goes on where it was. No answer that was there is asked for twice, and a stop
is no failed attempt, so nobody waits for a day."""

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
from harness_evolve.grow.grow import ANSWER_TOKENS, Grown, NoGrowth, Outcome
from harness_evolve.grow.plugin import ToolWriter
from tests.harness_evolve.grow.grow_support import (
    CAPABILITY,
    SMALL,
    able,
    folder_at,
    gap_named,
    grow,
    staged,
    without_check,
)
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    Desk,
    desk,
    held_tokens,
    used_tokens,
    whole_comparison,
)
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["desk"]
PYTHON_FOLDER = Path(__file__).parents[3]

# It counts how often it was asked, and answers a pack each time, as a model does. With a program of
# the test in its folder it answers that one.
ANSWERS = """
    import json, pathlib, sys
    from tests.harness_evolve.grow.grow_support import played_answer, played_files
    folder = pathlib.Path(sys.argv[1])
    asked = len(list(folder.glob("asked-*"))) + 1
    (folder / f"asked-{asked}").write_text(sys.stdin.read())
    other = {one.stem: one.read_text() for one in folder.glob("entry.mjs")}
    print(json.dumps(played_answer(played_files(**other), tokens=900)))
"""
# A model that does not answer: it writes its process id, and waits to be stopped.
WAITS = """
    import os, pathlib, sys, time
    place = pathlib.Path(sys.argv[1])
    (place / "pid.new").write_text(str(os.getpid()))
    (place / "pid.new").rename(place / "pid")
    time.sleep(600)
"""
# The growth in a process of its own, which the system kills at one call of the kernel.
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
    method, when = sys.argv[3], sys.argv[4]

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
        grow_for(system, home, clock, case, writer=counting_writer(folder))
"""


def counting_writer(folder: Path) -> ToolWriter:
    command = [sys.executable, "-c", textwrap.dedent(ANSWERS), str(folder)]
    return ToolWriter(command, SMALL, most_usd=0.0)


def asked(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.glob("asked-*"))


def again(made: Desk, folder: Path) -> Outcome:
    return grow(made, counting_writer(folder), gap_named(made, CAPABILITY))


def killed(home: Path, folder: Path, method: str, when: str) -> None:
    done = subprocess.run(
        [sys.executable, "-c", textwrap.dedent(DIES), str(home), str(folder), method, when],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        check=False,
        timeout=PATIENCE_S,
    )
    assert done.returncode == -signal.SIGKILL, done.stderr


@pytest.mark.parametrize(
    ("method", "when"),
    [
        ("guards.settle", "before"),
        ("guards.settle", "after"),
        ("store.stage_candidate", "before"),
        ("store.stage_candidate", "after"),
        ("promotion.propose", "before"),
        ("promotion.propose", "after"),
        ("promotion.check_part", "before"),
        ("promotion.check_part", "after"),
    ],
)
def test_after_a_kill_the_same_command_goes_on_and_the_model_is_asked_once(
    desk: Desk, tmp_path: Path, method: str, when: str
) -> None:
    able(desk)
    killed(desk.home, tmp_path, method, when)
    outcome = again(desk, tmp_path)
    assert isinstance(outcome, Grown), outcome
    assert asked(tmp_path) == ["asked-1"]
    assert [one["candidate_id"] for one in staged(desk)] == [outcome.candidate_id]
    assert used_tokens(desk) == 900


def test_a_pack_that_fails_after_a_stop_gives_its_money_back(desk: Desk, tmp_path: Path) -> None:
    """The stop came before the kit. The next call has no trial in its hand, and the kit refuses the
    pack: what was set aside for its comparison goes back at once all the same."""
    able(desk)
    (tmp_path / "entry.mjs").write_text(without_check("shape"))
    killed(desk.home, tmp_path, "promotion.check_part", "before")
    assert held_tokens(desk)[0] > 0
    outcome = again(desk, tmp_path)
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_KIT", outcome
    assert asked(tmp_path) == ["asked-1"]
    assert held_tokens(desk) == (0, 0) and used_tokens(desk) == 900
    runs = desk.system.call("run.list", {"open": True, "limit": 100})["runs"]
    assert [run["run_id"] for run in runs if run["run_id"].startswith("evolve-")] == []


class Command:
    """`python -m harness_evolve.grow` in a process of its own, with a model that never answers."""

    def __init__(self, home: Path, folder: Path) -> None:
        self.pid_file = folder / "pid"
        config = folder / "writer.json"
        told: Json = {
            "command": [sys.executable, "-c", textwrap.dedent(WAITS), str(folder)],
            "provider_id": SMALL.provider_id,
            "model_id": SMALL.model_id,
            "version": SMALL.version,
            "most_usd": 0.0,
        }
        config.write_text(json.dumps(told))
        options = ["--app-home", str(home), "--writer", str(config)]
        self.process = subprocess.Popen(
            [sys.executable, "-m", "harness_evolve.grow", "grow", *options],
            cwd=PYTHON_FOLDER,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    def model(self) -> int:
        """The process of the model, when it has begun."""
        until = time.monotonic() + PATIENCE_S
        while time.monotonic() < until:
            if self.pid_file.is_file():
                return int(self.pid_file.read_text())
            if self.process.poll() is not None:
                break
            time.sleep(0.05)
        raise AssertionError(f"the model did not start: {self.process.communicate()}")

    def stopped(self) -> str:
        model = self.model()
        self.process.send_signal(signal.SIGTERM)
        out, err = self.process.communicate(timeout=PATIENCE_S)
        assert (self.process.returncode, out) == (130, ""), err
        with pytest.raises(ProcessLookupError):
            os.kill(model, 0)
        return err


def test_a_stop_while_the_model_writes_costs_no_day_of_rest(desk: Desk, tmp_path: Path) -> None:
    able(desk)
    first = Command(desk.home, folder_at(tmp_path, "first"))
    first.model()
    # Before the model is asked the first time there is money for the trial and for two answers.
    whole = whole_comparison(30_000) + 2 * ANSWER_TOKENS
    assert held_tokens(desk) == (whole, 0)
    assert first.stopped().splitlines()[-1] == "grow: stopped"
    assert held_tokens(desk) == (whole, 0)
    assert staged(desk) == []

    folder = folder_at(tmp_path, "again")
    outcome = again(desk, folder)
    assert isinstance(outcome, Grown), outcome
    assert asked(folder) == ["asked-1"]
    # Nobody knows what the lost answer has used, so it counts as the most that it can be.
    assert used_tokens(desk) == ANSWER_TOKENS + 900


def test_whoever_stops_the_second_answer_too_waits_for_a_day(desk: Desk, tmp_path: Path) -> None:
    """The money is there for two answers. A third one would be more than was set aside."""
    able(desk)
    for name in ("first", "second"):
        Command(desk.home, folder_at(tmp_path, name)).stopped()
    folder = folder_at(tmp_path, "third")
    lost = again(desk, folder)
    assert isinstance(lost, NoGrowth) and "lost twice" in lost.why, lost
    waiting = again(desk, folder)
    assert isinstance(waiting, NoGrowth) and waiting.code == "cooldown", waiting
    assert asked(folder) == []
    # Whoever asks in vain holds none of the money of the day.
    assert held_tokens(desk)[0] == 0


def test_of_two_commands_at_the_same_time_one_waits(desk: Desk, tmp_path: Path) -> None:
    able(desk)
    first = Command(desk.home, folder_at(tmp_path, "first"))
    first.model()
    folder = folder_at(tmp_path, "second")
    second = again(desk, folder)
    assert isinstance(second, NoGrowth) and second.code == "busy", second
    assert asked(folder) == []
    first.stopped()
    outcome = again(desk, folder)
    assert isinstance(outcome, Grown), outcome
