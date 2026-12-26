"""Which processes are ours (plan §11.3): only what is proven is stopped, the rest is reported.

Every process here is one that the test itself started.
"""

from __future__ import annotations

import errno
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.arena import leftovers, processes
from harness_eval.arena.bare_table import rows
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError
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
from tests.harness_eval.arena.arena_kit import Tools, few_processes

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
    # stands in: /proc of Linux, which macOS does not have. There the other tests read the real one.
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


@pytest.mark.skipif(os.getuid() == 0, reason="nothing is refused to the administrator")
def test_a_not_permitted_answer_stops_nothing_and_raises_nothing() -> None:
    # The group of the first process of the system. The number 0 is only a question.
    with pytest.raises(PermissionError):
        os.killpg(1, 0)

    assert signal_group(1, 0) is False


@pytest.mark.parametrize("does", ["exit 1", "exit 0", "echo 'ps: no such column'"])
def test_an_unreadable_list_of_processes_is_an_error_and_not_an_empty_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, does: str
) -> None:
    Tools(monkeypatch, tmp_path).does("ps", does)

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE") as refused:
        process_table()

    # It has started, so no sandbox was in its way.
    assert "sandbox" not in str(refused.value)


def test_the_list_without_a_new_process_says_the_same_as_ps() -> None:
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        listed = {pid: item for pid, item in process_table().items() if item.user == os.getuid()}
        bare = {row[0]: row for row in rows(processes.PROC)}
    finally:
        child.kill()
        child.wait()

    # Others come and go between the two looks.
    both = [pid for pid in bare if pid in listed]
    assert {child.pid, os.getpid()} <= set(both)
    assert len(both) > 0.8 * len(listed)
    for pid in (child.pid, os.getpid()):
        item = listed[pid]
        assert bare[pid][1:4] == (item.parent, item.group, item.user)
        assert processes.same_start(bare[pid][4], item.started)


def test_the_files_of_linux_give_that_list_too(tmp_path: Path) -> None:
    ticks = os.sysconf("SC_CLK_TCK")
    (tmp_path / "stat").write_text("cpu 1 2 3\nbtime 1000\n", encoding="ascii")
    (tmp_path / "self").mkdir()
    for pid, state in ((20, "S"), (21, "Z")):
        rest = " ".join(["0"] * 16)
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "stat").write_text(
            f"{pid} (a) R (b) {state} 7 9 {rest} {5 * ticks} 0 0\n", encoding="ascii"
        )

    # The one that has ended and waits for its parent does not count.
    assert list(rows(tmp_path)) == [(20, 7, 9, os.getuid(), 1005)]


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
def test_a_list_that_has_no_room_to_start_says_so_and_sends_nobody_out_of_a_sandbox() -> None:
    # No room at all, also on a computer where the person has only a few processes.
    with few_processes(-(1 << 20)), pytest.raises(ArenaError) as refused:
        process_table()

    assert refused.value.code == NO_PROCESS_TABLE
    assert os.strerror(errno.EAGAIN) in str(refused.value)
    assert "sandbox" not in str(refused.value)


@pytest.mark.skipif(sys.platform != "darwin", reason="this is about sandbox-exec")
def test_a_list_that_a_sandbox_refuses_says_that_the_runner_has_to_start_outside() -> None:
    # `ps` has the rights of the administrator, and no sandbox lets such a program start by itself.
    behind = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"]
    look = "from harness_eval.arena.processes import process_table\nprocess_table()"
    ours = Path(processes.__file__).parents[2]

    done = subprocess.run(
        [*behind, sys.executable, "-c", look], cwd=ours, capture_output=True, text=True, check=False
    )

    last = done.stderr.splitlines()[-1]
    assert NO_PROCESS_TABLE in last
    assert last.endswith("start the runner outside of it")
