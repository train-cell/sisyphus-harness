"""Running one program (plan §11.3): a deadline, bounded output, and nothing left behind."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import bounded
from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError
from harness_eval.arena.isolate import new_mark
from harness_eval.arena.processes import Identity
from tests.harness_eval.arena.arena_kit import Disk, alive, lose_the_list, wait_for

CHILD = (
    "import signal, subprocess, sys, time, pathlib\n"
    "code = 'import signal, time\\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\\n"
    "print(1, flush=True)\\ntime.sleep(60)'\n"
    "child = subprocess.Popen([sys.executable, '-c', code], start_new_session={own},"
    " stdout=subprocess.PIPE)\n"
    "child.stdout.readline()\n"
    "pathlib.Path('child.pid').write_text(str(child.pid))\n"
)


def go(tmp_path: Path, code: str, **more: Any) -> RunResult:
    mark = new_mark()
    options: dict[str, Any] = {
        "cwd": tmp_path,
        "env": {"PATH": os.defpath, "HOME": str(tmp_path / mark)},
        "deadline_s": 20.0,
        "grace_s": 0.3,
        "output_limit": 1 << 16,
        "copy_dir": tmp_path,
        "stdin_text": None,
        "mark": mark,
    }
    return run_bounded([sys.executable, "-c", code], **(options | more))


# The same as a program of its own, for what would hit pytest too:
# a signal, or a limit of the system.
RUNNER = """
import resource, sys
from pathlib import Path
from tests.harness_eval.arena.test_arena_bounded import go
size = int(sys.argv[3])
if size:
    resource.setrlimit(resource.RLIMIT_FSIZE, (size, resource.getrlimit(resource.RLIMIT_FSIZE)[1]))
sys.stdout.buffer.write(go(Path(sys.argv[1]), sys.argv[2]).stdout)
"""


def runner(
    tmp_path: Path, code: str, *, largest_file: int = 0, start: str = RUNNER
) -> subprocess.Popen[bytes]:
    return subprocess.Popen(
        [sys.executable, "-c", start, str(tmp_path), code, str(largest_file)],
        cwd=Path(__file__).parents[3],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def child_pid(tmp_path: Path) -> int:
    return int((tmp_path / "child.pid").read_text(encoding="ascii"))


def test_a_program_that_ends_by_itself_keeps_its_code_and_its_output(tmp_path: Path) -> None:
    # It stays for a moment: of a program that ends before the first look the memory is unknown.
    code = (
        "import sys, time\nprint('Καλημέρα')\nprint('λάθος', file=sys.stderr)\ntime.sleep(1)\n"
        "sys.exit(7)"
    )

    result = go(tmp_path, code)

    assert result.exit_code == 7
    assert result.stdout.decode("utf-8") == "Καλημέρα\n"
    assert result.stderr.decode("utf-8") == "λάθος\n"
    assert not (result.timed_out or result.output_exceeded or result.leftovers)
    assert result.peak_memory_bytes is not None
    assert result.peak_memory_bytes > 0
    assert 0 < result.seconds < 20


def test_the_deadline_stops_the_program_and_a_child_that_ignores_the_first_signal(
    tmp_path: Path,
) -> None:
    result = go(tmp_path, CHILD.format(own=False) + "time.sleep(60)", deadline_s=1.5)

    assert result.timed_out
    assert not alive(child_pid(tmp_path))
    assert result.seconds < 5


def test_the_grace_time_lets_a_program_end_in_order(tmp_path: Path) -> None:
    code = (
        "import signal, sys, time\n"
        "signal.signal(signal.SIGTERM, lambda *a: (print('saved', flush=True), sys.exit(0)))\n"
        "print('ready', flush=True)\ntime.sleep(60)"
    )

    result = go(tmp_path, code, deadline_s=1.5, grace_s=5.0)

    assert result.stdout == b"ready\nsaved\n"
    assert result.timed_out


@pytest.mark.parametrize("own", [False, True])
def test_a_child_that_outlives_its_parent_is_stopped_and_named(tmp_path: Path, own: bool) -> None:
    # own=True: the child has a session of its own, so no signal to the group reaches it.
    result = go(tmp_path, CHILD.format(own=own))

    assert result.exit_code == 0
    assert child_pid(tmp_path) in {process.pid for process in result.leftovers}
    assert not alive(child_pid(tmp_path))
    assert result.not_stopped == ()


def test_a_program_of_the_system_that_left_the_group_is_followed_from_its_parent(
    tmp_path: Path,
) -> None:
    # macOS does not show the environment of its own programs, so no mark can find this one.
    code = (
        "import subprocess, time\n"
        "child = subprocess.Popen(['/bin/sleep', '60'], start_new_session=True)\n"
        "open('child.pid', 'w').write(str(child.pid))\ntime.sleep(1)"
    )

    result = go(tmp_path, code)

    assert [process.pid for process in result.leftovers] == [child_pid(tmp_path)]
    assert not alive(child_pid(tmp_path))


def test_a_grandchild_that_nobody_saw_is_found_by_its_mark(tmp_path: Path) -> None:
    # Both parents end at once, faster than the runner looks. It has none of our pipes, which would
    # be a proof as well, so only the mark is left.
    code = (
        "import os, sys, time\n"
        "if os.fork() == 0:\n    os.setsid()\n    if os.fork() == 0:\n"
        "        nothing = os.open(os.devnull, os.O_RDWR)\n"
        "        for number in range(3):\n            os.dup2(nothing, number)\n"
        "        open('child.pid', 'w').write(str(os.getpid()))\n"
        "        os.execv(sys.executable, [sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "    os._exit(0)\ntime.sleep(0.3)"
    )

    result = go(tmp_path, code)

    assert child_pid(tmp_path) in {process.pid for process in result.leftovers}
    assert not alive(child_pid(tmp_path))
    assert not result.output_held


def test_a_child_that_is_just_ending_is_no_leftover(tmp_path: Path) -> None:
    code = (
        "import subprocess, sys\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(0.3)'])"
    )

    assert go(tmp_path, code).leftovers == ()


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_a_flood_is_stopped_at_the_limit_on_both_outputs(tmp_path: Path, stream: str) -> None:
    code = f"import sys\nwhile True:\n    sys.{stream}.write('x' * 4096)"

    result = go(tmp_path, code)

    assert result.output_exceeded
    assert not result.timed_out
    assert len(getattr(result, stream)) == 1 << 16
    assert (tmp_path / stream).stat().st_size == 1 << 16


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_too_much_output_of_a_program_that_ended_first_counts_too(
    tmp_path: Path, stream: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The program writes and ends between two looks, because there is more time between them.
    monkeypatch.setattr(bounded, "POLL_S", 4.0)

    result = go(tmp_path, f"import sys, time\ntime.sleep(0.7)\nsys.{stream}.write('x' * 70000)")

    assert result.exit_code == 0
    assert result.output_exceeded
    assert len(getattr(result, stream)) == 1 << 16


def test_exactly_the_limit_is_allowed(tmp_path: Path) -> None:
    assert not go(tmp_path, "print('x' * 65535)").output_exceeded


def test_a_prompt_that_is_not_read_neither_hangs_nor_gets_lost(tmp_path: Path) -> None:
    long = "Διόρθωσε το. " * 100_000  # more than a pipe holds

    closed = go(tmp_path, "import sys, time\nsys.stdin.close()\ntime.sleep(0.5)", stdin_text=long)
    read = go(tmp_path, "import sys\nprint(len(sys.stdin.read()))", stdin_text=long)
    waits = go(tmp_path, "import time\ntime.sleep(60)", stdin_text=long, deadline_s=1.0)

    assert closed.stdin_refused
    assert not read.stdin_refused
    assert read.stdout.strip() == str(len(long)).encode()
    assert waits.timed_out


@pytest.mark.parametrize("argv", [[], [""], ["/not/there"], [sys.executable, "-c", "zero \0 byte"]])
def test_a_program_that_cannot_start_is_one_clear_error(tmp_path: Path, argv: list[str]) -> None:
    with pytest.raises(ArenaError) as refused:
        run_bounded(
            argv,
            cwd=tmp_path,
            env={},
            deadline_s=5,
            grace_s=0,
            output_limit=1 << 16,
            copy_dir=None,
            stdin_text=None,
            mark=new_mark(),
        )

    assert refused.value.code in {"ERR_ARM_COMMAND", "ERR_ARM_START"}


def test_the_identity_is_told_at_once(tmp_path: Path) -> None:
    told: list[tuple[float, Identity]] = []
    began = time.monotonic()

    go(
        tmp_path,
        "import time\ntime.sleep(2)",
        on_start=lambda who: told.append((time.monotonic() - began, who)),
    )

    ((after, who),) = told
    assert after < 1.5
    assert who.started is not None
    assert abs(who.started - time.time()) < 60
    assert who.boot


@pytest.mark.parametrize("own", [False, True])
def test_an_error_of_the_runner_leaves_no_program_behind(tmp_path: Path, own: bool) -> None:
    # Somebody presses Ctrl-C while the program works.
    ours = runner(tmp_path, CHILD.format(own=own) + "time.sleep(60)")
    wait_for((tmp_path / "child.pid").exists, "the child of the program")
    wait_for(lambda: bool((tmp_path / "child.pid").read_text(encoding="ascii")), "its number")
    time.sleep(0.5)

    ours.send_signal(signal.SIGINT)
    _, said = ours.communicate(timeout=60)

    assert ours.returncode == -signal.SIGINT
    assert b"KeyboardInterrupt" in said
    assert not alive(child_pid(tmp_path))


def test_a_disk_that_fills_up_stops_the_program(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bounded, "MIN_FREE_BYTES", 1 << 62)

    result = go(tmp_path, "import time\ntime.sleep(60)")

    assert result.disk_low
    assert result.seconds < 10


def test_the_room_that_comes_back_with_the_end_of_a_program_is_measured(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # As long as the program lives, the disk is full.
    told: list[Identity] = []
    Disk(monkeypatch, lambda _: 100 if told and alive(told[0].group) else 700)
    monkeypatch.setattr(bounded, "MIN_FREE_BYTES", 500)

    result = go(tmp_path, "import time\ntime.sleep(60)", on_start=told.append)

    # Files that were removed while they were still open.
    assert (result.disk_low, result.disk_freed) == (True, 600)


def test_a_program_that_ends_has_given_no_room_back(tmp_path: Path) -> None:
    result = go(tmp_path, "print(1)")

    assert (result.disk_low, result.disk_freed) == (False, 0)


def open_files() -> set[str]:
    return {entry.name for entry in Path("/dev/fd").iterdir()}


def test_no_pipe_stays_open_when_the_list_of_processes_fails_at_the_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bounded, "SAMPLE_S", 0.01)
    # A child that left the group has both outputs, so nothing but us closes the pipes.
    child = CHILD.format(own=True).replace(" stdout=subprocess.PIPE)", ")")
    code = child.replace("child.stdout.readline()\n", "") + "time.sleep(60)"

    def lose(who: Identity) -> None:
        place = tmp_path / "child.pid"
        wait_for(lambda: place.exists() and bool(place.read_bytes()), "the number of the child")
        lose_the_list(monkeypatch)

    before = open_files()
    with pytest.raises(ArenaError, match=NO_PROCESS_TABLE) as lost:
        go(tmp_path, code, on_start=lose)

    assert open_files() == before
    # The error still holds everything that was open when it came.
    assert lost.tb is not None
    # Without any list nobody can prove who the children were, so this one is left alone.
    subprocess.run(["/bin/kill", "-9", str(child_pid(tmp_path))], check=True)
