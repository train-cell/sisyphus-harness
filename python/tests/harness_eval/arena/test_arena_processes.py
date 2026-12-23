"""Which processes are ours (plan §11.3): only what is proven is stopped, the rest is reported.

Every process here is one that the test itself started.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.arena import leftovers, processes
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import new_mark
from harness_eval.arena.leftovers import find_marked, stop_recorded
from harness_eval.arena.processes import (
    Identity,
    Process,
    boot_id,
    process_table,
    same_start,
    signal_group,
    stop,
)

SLEEP = [sys.executable, "-c", "import time; time.sleep(60)"]
DEAF = [
    sys.executable,
    "-c",
    "import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
    "print('ready', flush=True)\ntime.sleep(60)",
]


class Started:
    """Starts programs in groups of their own, and ends them after the test."""

    def __init__(self) -> None:
        self.all: list[subprocess.Popen[bytes]] = []

    def __call__(
        self, argv: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None
    ) -> subprocess.Popen[bytes]:
        proc = subprocess.Popen(
            argv,
            cwd=cwd,
            env={"PATH": os.defpath, **(env or {})},
            stdout=subprocess.PIPE,
            start_new_session=True,
        )
        self.all.append(proc)
        return proc


@pytest.fixture
def started() -> Iterator[Started]:
    box = Started()
    yield box
    for proc in box.all:
        proc.kill()
        proc.wait()


def identity(proc: subprocess.Popen[bytes]) -> Identity:
    return Identity(proc.pid, process_table()[proc.pid].started, boot_id())


def test_a_recorded_group_with_its_own_start_time_is_stopped(started: Started) -> None:
    proc = started(SLEEP)

    incidents = stop_recorded([identity(proc)], new_mark(), 0.5)

    assert proc.wait(timeout=5) == -15
    assert str(proc.pid) in incidents[0]


def test_a_program_that_ignores_the_first_signal_is_killed(started: Started) -> None:
    proc = started(DEAF)
    assert proc.stdout is not None
    proc.stdout.readline()

    stop_recorded([identity(proc)], new_mark(), 0.3)

    assert proc.wait(timeout=5) == -9


@pytest.mark.parametrize("wrong", ["start", "no start", "boot", "no boot"])
def test_a_group_that_only_has_the_recorded_number_is_left_alone(
    started: Started, wrong: str
) -> None:
    proc = started(SLEEP)
    real = identity(proc)
    assert real.started is not None
    recorded = {
        "start": replace(real, started=real.started - 3600),
        "no start": replace(real, started=None),
        "boot": replace(real, boot="another start of the system"),
        "no boot": replace(real, boot=None),
    }[wrong]

    incidents = stop_recorded([recorded], new_mark(), 0.2)

    assert proc.poll() is None
    assert len(incidents) == 1
    assert incidents[0].startswith("ERR_LEFTOVER_NOT_PROVEN")
    assert str(proc.pid) in incidents[0]


def test_an_orphan_with_the_mark_in_its_environment_is_found_and_stopped(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    code = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'],"
        " start_new_session=True, stdout=subprocess.DEVNULL)\nprint(child.pid, flush=True)"
    )
    parent = started([sys.executable, "-c", code], env={"HOME": str(tmp_path / mark / "home")})
    assert parent.stdout is not None
    orphan = int(parent.stdout.readline())
    parent.wait(timeout=10)

    # No group was recorded: the runner died before it could.
    incidents = stop_recorded([], mark, 0.5)

    assert orphan not in process_table()
    assert str(orphan) in incidents[0]


def test_a_shell_that_a_person_opened_in_the_folder_is_reported_and_left_alone(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    proc = started(SLEEP, cwd=folder)

    incidents = stop_recorded([], mark, 0.2)

    assert proc.poll() is None
    assert incidents == [f"{leftovers.NOT_PROVEN}: {proc.pid}"]


def test_a_mark_that_is_only_an_argument_proves_nothing(started: Started, tmp_path: Path) -> None:
    # A person may look at the folder with a program of their own, also from inside it.
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    proc = started([*SLEEP, str(folder)], cwd=folder)

    found = find_marked(process_table(), mark)

    assert found.ours == ()
    assert [process.pid for process in found.suspected] == [proc.pid]


def test_the_files_of_linux_are_read_the_same_way(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # A made-up /proc: 20 has the mark in its environment and a living parent, 21 only stands in
    # the folder, 22 has nothing to do with it, and 23 cannot be read.
    mark, me = new_mark(), os.getuid()
    for pid, environment, folder in (
        (20, f"A=b\0HOME=/tmp/{mark}/home\0", "/"),
        (21, "HOME=/Users/example\0", f"/tmp/{mark}/work"),
        (22, "HOME=/Users/example\0", "/Users/example"),
    ):
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "environ").write_text(environment, encoding="utf-8")
        (tmp_path / str(pid) / "cwd").symlink_to(folder)
    monkeypatch.setattr(processes, "PROC", tmp_path)
    table = {pid: Process(pid, 9, pid, me, 1, 100) for pid in (9, 20, 21, 22, 23)}

    found = find_marked(table, mark)

    assert [process.pid for process in found.ours] == [20]
    assert [process.pid for process in found.suspected] == [21]


def test_a_process_older_than_the_attempt_is_never_looked_at(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    started(SLEEP, cwd=folder, env={"HOME": str(folder)})
    known = process_table()

    found = find_marked(process_table(), mark, known)

    assert (found.ours, found.suspected) == ((), ())


@pytest.mark.parametrize("hours", [-5, 5])
def test_a_clock_that_was_set_during_the_attempt_hides_no_process(
    started: Started, tmp_path: Path, hours: int
) -> None:
    # The start time comes from the clock. What was not in the list before is new all the same.
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    known = process_table()
    proc = started(SLEEP, cwd=folder)
    table = process_table()
    table[proc.pid] = replace(table[proc.pid], started=table[proc.pid].started + hours * 3600)

    assert [p.pid for p in find_marked(table, mark, known).suspected] == [proc.pid]
    # The same number with another start time is another process.
    assert [p.pid for p in find_marked(process_table(), mark, table).suspected] == [proc.pid]


def test_the_start_time_is_compared_again_before_a_signal(started: Started) -> None:
    proc = started(SLEEP)
    old = replace(process_table()[proc.pid], started=1)  # the number was given to another one

    assert stop([old], 0.1) == []
    assert proc.poll() is None


def test_start_times_are_the_same_within_one_second_and_unknown_is_never_the_same() -> None:
    assert same_start(100, 101)
    assert not same_start(100, 102)
    assert not same_start(None, None)
    assert not same_start(100, None)


def test_a_group_that_ended_is_gone_and_no_error(started: Started) -> None:
    proc = started([sys.executable, "-c", "pass"])
    deadline = time.monotonic() + 10
    while proc.pid in process_table() and time.monotonic() < deadline:
        time.sleep(0.05)

    # It has ended, but nobody has waited for it. macOS answers "not permitted" then.
    assert signal_group(proc.pid, 15) in (True, False)
    proc.wait()
    assert signal_group(proc.pid, 15) is False


def test_a_not_permitted_answer_stops_nothing_and_raises_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(group: int, sig: int) -> None:
        raise PermissionError(1, "Operation not permitted")

    monkeypatch.setattr(os, "killpg", refuse)

    assert signal_group(4242, 15) is False


def test_an_unreadable_list_of_processes_is_an_error_and_not_an_empty_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(processes, "run_tool", lambda argv: "")

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE"):
        process_table()
