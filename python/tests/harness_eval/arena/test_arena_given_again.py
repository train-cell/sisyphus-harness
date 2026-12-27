"""A number belongs to a program only until somebody has waited for it (plan §11.3). Then the system
gives it to the next one, on a busy computer within minutes, and that one is a stranger.

Every process here is one that the test itself started.
"""

from __future__ import annotations

import os
import signal
import subprocess
import sys
from collections.abc import Callable, Iterable
from pathlib import Path

import pytest
from harness_eval.arena import bounded
from harness_eval.arena.bare_table import state_and_start
from harness_eval.arena.processes import (
    PROC,
    Identity,
    Process,
    freeze,
    has_ended,
    process_table,
    stop,
)
from tests.harness_eval.arena.arena_kit import alive, wait_for
from tests.harness_eval.arena.test_arena_bounded import go
from tests.harness_eval.arena.test_arena_processes import SLEEP, Started, started

__all__ = ["started"]
# It outlives its first parent, does not end when it is told to, and looks all the time whether the
# number of that one is free. One that has ended and was not waited for still has its number.
ASKS = (
    "import os, signal, sys, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
    "print('ready', flush=True)\nwhile True:\n    try:\n        os.kill(int(sys.argv[1]), 0)\n"
    "    except ProcessLookupError:\n        open('free', 'w').close()\n    time.sleep(0.01)\n"
)
BEGINS = (
    "import os, subprocess, sys, time\nfirst = str(os.getpid())\n"
    "def begin(own):\n"
    f"    child = subprocess.Popen([sys.executable, '-c', {ASKS!r}, first], start_new_session=own,"
    " stdout=subprocess.PIPE)\n    child.stdout.readline()\n"
)
LEAVES = "time.sleep(1)\nif os.fork() == 0:\n    begin(True)\n    os._exit(0)\nos.wait()\n"


@pytest.mark.parametrize(
    ("code", "deadline_s"),
    [
        pytest.param("begin(False)", 20.0, id="a child in its group"),
        pytest.param("begin(True)", 20.0, id="a child in a session of its own"),
        pytest.param(LEAVES, 20.0, id="a lost child"),
        pytest.param("begin(False)\ntime.sleep(60)", 1.5, id="past the deadline"),
    ],
)
def test_the_number_of_a_program_is_ours_until_its_family_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: str, deadline_s: float
) -> None:
    # As long as it is, no signal to its group can reach a stranger. Nobody sees the lost child as
    # one of the family, because the runner does not look so often here.
    monkeypatch.setattr(bounded, "SAMPLE_S", 60)
    told: list[Identity] = []

    result = go(tmp_path, BEGINS + code, deadline_s=deadline_s, grace_s=1.0, on_start=told.append)

    assert result.leftovers or result.timed_out
    assert result.not_stopped == ()
    assert not (tmp_path / "free").exists()
    # Afterwards it is given back.
    with pytest.raises(ChildProcessError):
        os.waitpid(told[0].group, os.WNOHANG)


def test_who_is_not_told_the_end_of_a_program_starts_none(tmp_path: Path) -> None:
    # The system waits for the programs of such a runner by itself, so their numbers are free at
    # once, and each of them seems to have ended in order.
    code = (
        "import signal, sys\nfrom pathlib import Path\n"
        "from tests.harness_eval.arena.test_arena_bounded import go\n"
        "signal.signal(signal.SIGCHLD, signal.SIG_IGN)\n"
        "go(Path(sys.argv[1]), \"open('ran', 'w'); raise SystemExit(3)\")\n"
    )

    done = subprocess.run(
        [sys.executable, "-c", code, str(tmp_path)],
        cwd=Path(__file__).parents[3],
        capture_output=True,
        text=True,
        check=False,
    )

    assert "ERR_NOT_STARTED" in done.stderr
    assert not (tmp_path / "ran").exists()


def _stop(processes: Iterable[Process]) -> object:
    return stop(processes, 0.5)


def _freeze(processes: Iterable[Process]) -> None:
    freeze(lambda: processes)


@pytest.mark.parametrize("act", [_stop, _freeze])
def test_a_number_that_was_given_back_between_two_signals_gets_none(
    started: Started, monkeypatch: pytest.MonkeyPatch, act: Callable[[Iterable[Process]], object]
) -> None:
    first, second = started(SLEEP), started(SLEEP)
    table, real = process_table(), os.kill
    told: list[int] = []

    def kill(pid: int, sig: int) -> None:
        told.append(pid)
        real(pid, sig)
        if second.returncode is None:
            real(second.pid, signal.SIGKILL)
            second.wait()

    # stands in: the moment between two signals, in which another program ends by itself
    monkeypatch.setattr(os, "kill", kill)

    act([table[first.pid], table[second.pid]])

    assert first.pid in told
    assert second.pid not in told


def test_one_process_is_asked_whether_it_has_ended_and_when_it_began(started: Started) -> None:
    lives, ended = started(SLEEP), started(["true"])
    wait_for(lambda: not alive(ended.pid), "the end of `true`")
    table = process_table()

    said = {pid: state_and_start(PROC, pid) for pid in (lives.pid, 1, ended.pid)}

    # The first process belongs to somebody else, and about those the quick question says nothing.
    assert (said[lives.pid], said[1]) == (
        (False, table[lives.pid].started),
        (False, table[1].started),
    )
    # Nobody has waited for this one yet, so it still has its number.
    assert said[ended.pid] is not None
    assert (ended.pid in table, has_ended(ended.pid), has_ended(lives.pid)) == (False, True, False)
    ended.wait()
    assert state_and_start(PROC, ended.pid) is None
    assert not has_ended(ended.pid)


def test_the_files_of_linux_say_the_same_about_one_process(tmp_path: Path) -> None:
    ticks = os.sysconf("SC_CLK_TCK")
    (tmp_path / "stat").write_text("btime 1000\n", encoding="ascii")
    rest = " ".join(["0"] * 16)
    rows = {
        20: f"20 (a) Z (b) S 7 9 {rest} {5 * ticks} 0 3",
        21: f"21 (a) Z 7 9 {rest} 0 0 3",
        22: "",
    }
    for pid, text in rows.items():
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "stat").write_text(text, encoding="ascii")

    # 22 is just ending, and nobody has the number 23.
    found = [state_and_start(tmp_path, pid) for pid in (20, 21, 22, 23)]

    assert found == [(False, 1005), (True, 1000), None, None]


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux gives `top` no such rights")
def test_a_program_with_the_rights_of_somebody_else_is_stopped_too(started: Started) -> None:
    # An arm can start it, and it is a child of ours all the same.
    proc = started(["/usr/bin/top", "-l", "0", "-s", "60"])
    row = process_table()[proc.pid]
    assert row.user == 0

    assert stop([row], 0.5) == []

    assert proc.wait(timeout=5) == -signal.SIGTERM
