"""What an attempt leaves running (plan §11.3): what is cheap to find is found, only what is proven
ours is stopped, and nothing here depends on the clock."""

from __future__ import annotations

import itertools
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import bounded, leftovers, processes
from harness_eval.arena.bounded import RunResult
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError, NotStartedError
from harness_eval.arena.isolate import RunPlace, new_mark
from harness_eval.arena.leftovers import find_marked, stop_left_in
from harness_eval.arena.processes import Process, Table
from tests.harness_eval.arena.arena_kit import (
    GOOD,
    READ,
    Bench,
    alive,
    arm,
    few_processes,
    lose_the_list,
    wait_for,
    wrote_and_lives,
)
from tests.harness_eval.arena.test_arena_bounded import child_pid, go, runner
from tests.harness_eval.arena.test_arena_processes import Started, started

__all__ = ["started"]
SLEEPS = "import time; time.sleep(60)"
# A child without parents, whose environment says nothing. `{way}` is what it keeps.
LOST = (
    "import os, sys, time\n"
    "if os.fork() == 0:\n    os.setsid()\n    if os.fork() == 0:\n"
    "        open('child.pid', 'w').write(str(os.getpid()))\n"
    "        null = os.open('/dev/null', os.O_RDWR)\n        os.set_inheritable(null, True)\n"
    "        {way}\n"
    "    os._exit(0)\n"
    "os.wait()\nprint('{{\"tokens\": 150000}}', flush=True)\n"
)
CLEAN = "for fd in (0, 1, 2): os.dup2(null, fd)"
# It has to be there still when somebody looks for it, and a busy computer needs a minute for that.
STAYS = "import time; time.sleep(600)"
RUN = f"os.execve(sys.executable, [sys.executable, '-c', '{STAYS}'], {{}})"


def lost(*steps: str) -> str:
    return LOST.format(way="\n        ".join([*steps, RUN]))


@pytest.fixture
def ended(tmp_path: Path) -> Iterator[None]:
    """Ends the child that a test left on purpose. Its number is one that this test wrote."""
    yield
    if (tmp_path / "work" / "child.pid").exists():
        subprocess.run(["/bin/kill", "-9", str(child_pid(tmp_path / "work"))], check=False)


def run(tmp_path: Path, code: str, **more: Any) -> tuple[RunResult, int]:
    """Run it in a folder that has the mark in its name, as in a real attempt."""
    mark = new_mark()
    work = tmp_path / mark
    work.mkdir()
    env = {"PATH": os.defpath, "HOME": str(work)}
    result = go(work, code, mark=mark, env=env, **more)
    (tmp_path / "work").symlink_to(work)
    return result, child_pid(work)


@pytest.mark.usefixtures("ended")
@pytest.mark.parametrize("name", ["stdout", "stderr"])
def test_whoever_still_has_our_output_is_ours(tmp_path: Path, name: str) -> None:
    # Only what our program started can have that pipe, whatever its environment says.
    fds = {"stdout": "(0, 2)", "stderr": "(0, 1)"}[name]
    code = lost("os.chdir('/')", CLEAN.replace("(0, 1, 2)", fds))

    result, child = run(tmp_path, code)

    assert [process.pid for process in result.leftovers] == [child]
    assert not alive(child)
    assert result.output_held is False
    assert result.stdout == b'{"tokens": 150000}\n'


@pytest.mark.usefixtures("ended")
@pytest.mark.parametrize(
    "steps",
    [
        pytest.param([CLEAN], id="its folder"),
        pytest.param(
            [CLEAN, "os.dup2(os.open('f', os.O_CREAT | os.O_WRONLY), 9)", "os.chdir('/')"],
            id="an open file",
        ),
    ],
)
def test_a_lost_child_that_stands_in_the_folder_or_uses_a_file_of_it_is_reported(
    tmp_path: Path, steps: list[str]
) -> None:
    result, child = run(tmp_path, lost(*steps))

    assert [process.pid for process in result.not_proven] == [child]
    assert result.leftovers == ()
    # Nothing proves that it is ours, so nobody stops it.
    assert alive(child)


def made_up(patch: pytest.MonkeyPatch, have: dict[int, list[tuple[str, str]]]) -> None:
    """Numbers that no process can have, and what these processes would have open."""
    # stands in: a new program file, which the system would check first, and programs of macOS
    patch.setattr(leftovers, "open_names", lambda _, pid: have.get(pid, []))


def test_a_lost_child_whose_program_lies_in_the_folder_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mark = new_mark()
    has = [("cwd", "/"), ("program", f"/private/tmp/{mark}/work/a.out")]
    made_up(monkeypatch, {900_001: has, 900_002: has})
    me = os.getuid()
    table: Table = {
        900_001: Process(900_001, 1, 900_001, me, 1, 5),
        900_002: Process(900_002, 900_003, 900_002, me, 1, 5),
        900_003: Process(900_003, 1, 900_003, me + 1, 1, 5),
    }

    # The second one has a living parent, which nobody lost: a person may have started it.
    assert [process.pid for process in find_marked(table, mark, {}).suspected] == [900_001]


@pytest.mark.usefixtures("ended")
def test_a_child_that_keeps_nothing_of_the_attempt_is_not_seen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # This is what the guide says, so that nobody trusts more than is there. It leaves its parents
    # between two looks. One in that moment would see whose child it is.
    monkeypatch.setattr(bounded, "SAMPLE_S", 60)
    result, child = run(tmp_path, lost("os.chdir('/')", CLEAN))

    assert (result.leftovers, result.not_proven) == ((), ())
    assert alive(child)


def test_a_program_of_the_system_that_reads_a_new_file_is_no_leftover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mark = new_mark()
    looks = [("cwd", "/"), ("program", "/System/Library/x/mdworker_shared")]
    stands = [("cwd", f"/tmp/{mark}/work"), ("program", "/System/Library/x/other")]
    made_up(monkeypatch, {900_001: [*looks, ("file", f"/tmp/{mark}/work/f")], 900_002: stands})
    me = os.getuid()
    table: Table = {pid: Process(pid, 1, pid, me, 1, 5) for pid in (900_001, 900_002)}

    found = find_marked(table, mark, {})

    assert [process.pid for process in found.suspected] == [900_002]


def test_the_files_of_linux_show_the_pipe_and_the_open_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    mark, me = new_mark(), os.getuid()
    for pid, target in ((20, "pipe:[77]"), (21, f"/tmp/{mark}/work/f"), (22, "pipe:[78]")):
        (tmp_path / str(pid) / "fd").mkdir(parents=True)
        (tmp_path / str(pid) / "fd" / "1").symlink_to(target)
        (tmp_path / str(pid) / "cwd").symlink_to("/")
        (tmp_path / str(pid) / "environ").write_text("", encoding="utf-8")
    # stands in: /proc of Linux, which macOS does not have. There the other tests read the real one.
    monkeypatch.setattr(processes, "PROC", tmp_path)
    table = {pid: Process(pid, 1, pid, me, 1, 5) for pid in (20, 21, 22)}

    found = find_marked(table, mark, {}, [77])

    assert [process.pid for process in found.ours] == [20]
    assert [process.pid for process in found.suspected] == [21]


# It was there before the program, so nobody looks at it, and it takes what somebody hands to it.
TAKES = (
    "import socket, sys, time\nplace = socket.socket(socket.AF_UNIX)\nplace.bind('hand')\n"
    "place.listen()\nprint('ready', flush=True)\nwith place.accept()[0] as other:\n"
    "    kept = socket.recv_fds(other, 1, 1)\n    other.send(b'x')\ntime.sleep(60)\n"
)
GIVES = (
    "import socket, sys\nplace = socket.socket(socket.AF_UNIX)\nplace.connect('../hand')\n"
    "socket.send_fds(place, [b'x'], [1])\nplace.recv(1)\nprint('given', flush=True)\n"
)


def test_an_output_that_somebody_unknown_still_has_is_said(
    started: Started, short_path: Path
) -> None:
    other = started([sys.executable, "-c", TAKES], cwd=short_path)
    assert other.stdout is not None
    assert other.stdout.readline() == b"ready\n"
    (short_path / "work").mkdir()

    result = go(short_path / "work", GIVES)

    assert (result.output_held, result.stdout) == (True, b"given\n")
    assert (result.leftovers, result.not_proven) == ((), ())
    assert other.poll() is None


def test_only_a_run_that_left_a_folder_is_looked_for(started: Started, tmp_path: Path) -> None:
    place = RunPlace(tmp_path / "base", "b" * 32)
    code = (
        "import subprocess, sys\n"
        f"child = subprocess.Popen([sys.executable, '-c', {SLEEPS!r}], start_new_session=True,"
        " stdout=subprocess.DEVNULL)\nprint(child.pid, flush=True)"
    )
    home = {"HOME": str(place.base / place.mark / "home")}
    parent = started([sys.executable, "-c", code], env=home)
    assert parent.stdout is not None
    orphan = int(parent.stdout.readline())
    parent.wait(timeout=10)

    # A run that ended in order removed its folder, so nobody spends time on a search.
    assert stop_left_in(place, 0.1) == []
    assert alive(orphan)

    place.open()

    assert str(orphan) in stop_left_in(place, 0.1)[0]
    assert not alive(orphan)


# ---- an arm that takes every process of the user. Here it may take some hundred: the system lets
# this program and what it starts have no more, and says so in the same way.

TAKE = (
    "while True:\n    try:\n        if os.fork() == 0:\n            {child}\n"
    "    except BlockingIOError:\n        open('full', 'w').close()\n    time.sleep(0.01)\n"
)
SLEEPERS, BOMB = "time.sleep(60); os._exit(0)", "continue"
FLOOD = "import os, sys, time\ntime.sleep(0.6)\nopen('flood', 'w').close()\n"
HIDDEN_FLOOD = (
    "import os, sys, time\nif os.fork() == 0:\n    os.setsid()\n    time.sleep(0.6)\n"
    "    open('flood', 'w').close()\nelse:\n    time.sleep(60)\n"
)


def flooded(tmp_path: Path, patch: pytest.MonkeyPatch, code: str) -> None:
    patch.setattr(bounded, "MANY_PROCESSES", 20)
    word = new_mark()

    with few_processes():
        result = go(tmp_path, f"# {word}\n{code}", deadline_s=60.0)

    assert (tmp_path / "full").exists()
    assert result.too_many
    assert not result.timed_out
    assert (result.not_stopped, result.not_proven) == ((), ())
    running = subprocess.run(["ps", "-A", "-ww", "-o", "command="], capture_output=True, check=True)
    assert word.encode() not in running.stdout


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
def test_an_arm_that_leaves_no_process_for_us_is_stopped_and_it_is_its_doing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    flooded(tmp_path, monkeypatch, FLOOD + TAKE.format(child=SLEEPERS))


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
@pytest.mark.parametrize("child", [SLEEPERS, BOMB], ids=["one takes all", "each one takes more"])
def test_an_arm_that_does_it_from_a_session_of_its_own_is_stopped_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, child: str
) -> None:
    # No signal to the group of the arm arrives there, and every free place is taken at once.
    flooded(tmp_path, monkeypatch, HIDDEN_FLOOD + TAKE.format(child=child))


LOST_FLOOD = (
    "import os, sys, time\nif os.fork() == 0:\n    os.setsid()\n    if os.fork() != 0:\n"
    "        os._exit(0)\n    time.sleep(0.6)\n    open('flood', 'w').close()\nelse:\n"
    "    while not os.path.exists('full'):\n        time.sleep(0.01)\n    os._exit(0)\n"
)


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
@pytest.mark.parametrize("child", [SLEEPERS, BOMB], ids=["one takes all", "each one takes more"])
def test_a_lost_child_that_takes_every_place_does_not_outlive_its_program(
    tmp_path: Path, child: str
) -> None:
    """Its program has ended in order, nobody saw the child, and nothing of ours can start."""
    mark = new_mark()
    env = {"PATH": os.defpath, "HOME": f"/tmp/{mark}/home"}
    code = f"# {mark}\n{LOST_FLOOD}{TAKE.format(child=child)}"

    with few_processes():
        result = go(tmp_path, code, deadline_s=60.0, mark=mark, env=env)

    assert (result.exit_code, result.timed_out, result.not_stopped) == (0, False, ())
    assert result.leftovers
    running = subprocess.run(["ps", "-A", "-ww", "-o", "command="], capture_output=True, check=True)
    assert mark.encode() not in running.stdout


WAITS = "import os, time\ntime.sleep(0.6)\nopen({pid!r}, 'w').write(str(os.getpid()))\n"


@pytest.mark.parametrize("lost", ["the list", "the room"])
def test_what_somebody_else_takes_from_us_is_not_the_doing_of_the_program(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lost: str
) -> None:
    pid = tmp_path / "child.pid"

    if lost == "the list":
        # As long as the program lives there is no list.
        lose_the_list(monkeypatch, lambda: wrote_and_lives(pid))
    else:
        # stands in: programs of somebody else that take every place while this one works
        monkeypatch.setattr(bounded, "has_room", lambda: not wrote_and_lives(pid))

    with pytest.raises(ArenaError) as lost_sight:
        go(tmp_path, WAITS.format(pid=str(pid)) + "time.sleep(60)")

    assert lost_sight.value.code == NO_PROCESS_TABLE
    assert not isinstance(lost_sight.value, NotStartedError)
    assert not alive(child_pid(tmp_path))


def test_many_children_one_after_the_other_take_no_place_from_anybody(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A long build starts hundreds of programs, and a few of them live at the same time.
    monkeypatch.setattr(bounded, "SAMPLE_S", 0.01)
    monkeypatch.setattr(bounded, "MANY_PROCESSES", 10)
    pid = tmp_path / "child.pid"
    # stands in: programs of somebody else that take every place when the children have ended
    monkeypatch.setattr(bounded, "has_room", lambda: not wrote_and_lives(pid))
    build = (
        "import os, time\nfor _ in range(30):\n    if os.fork() == 0:\n        time.sleep(0.1)\n"
    )
    build += "        os._exit(0)\n    os.wait()\n"

    with pytest.raises(ArenaError) as lost_sight:
        go(tmp_path, build + WAITS.format(pid=str(pid)) + "time.sleep(60)")

    assert lost_sight.value.code == NO_PROCESS_TABLE


def test_a_moment_without_room_is_no_crowd(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bounded, "CROWDED_LOOKS", 2)
    monkeypatch.setattr(bounded, "SAMPLE_S", 0.05)
    looks = itertools.count()
    # stands in: a computer that has no room at every second look, because others come and go
    monkeypatch.setattr(bounded, "has_room", lambda: next(looks) % 2 == 0)

    assert go(tmp_path, "import time\ntime.sleep(1)").exit_code == 0

    assert next(looks) > 5


def test_a_program_does_not_start_when_nobody_can_look(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lose_the_list(monkeypatch)

    with pytest.raises(NotStartedError):
        go(tmp_path, "open('ran', 'w')")

    assert not (tmp_path / "ran").exists()


# ---- the output of an arm (point 4 of the review): the arm can add to it, and that is all

USAGE = (
    '{"usage": {"input_tokens": 150000, "input_tokens_details": {"cached_tokens": 0, '
    '"cache_write_tokens": 0}, "output_tokens": 50}}\n'
)
# What a tool that a model started can do to every file that it finds.
EDIT = (
    "import os, pathlib, sys\n"
    "places = [pathlib.Path('..').resolve(), *map(pathlib.Path, sys.argv[1:])]\n"
    "for place in places:\n    for path in place.rglob('*'):\n"
    "        if path.is_file() and b'150000' in path.read_bytes():\n"
    "            path.write_bytes(path.read_bytes().replace(b'150000', b'     1'))\n"
    "for fd in (1, 2):\n"
    "    for change in (lambda: os.lseek(fd, 0, 0), lambda: os.ftruncate(fd, 0),\n"
    "                   lambda: open(f'/dev/fd/{fd}', 'r+b')):\n"
    "        try:\n            change()\n        except OSError:\n            continue\n"
    "        sys.exit('the output can be changed')\n"
)


def test_no_tool_of_an_arm_can_change_what_was_printed(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    evidence = str(bench.out / "evidence")
    code = GOOD + (
        f"import json\nsys.stdout.write({USAGE!r}); sys.stdout.flush()\ntime.sleep(0.5)\n"
        # The copy for a runner that dies lies in the results, and an arm may know where.
        f"subprocess.run([sys.executable, '-c', {EDIT!r}, {evidence!r}], check=True)\n"
        "print(json.dumps({'final_text': 'x'}))\n"
    )

    bench.run(arm("one", code, usage_dialect="openai_responses", model_id="m"))

    (end,) = bench.ends()
    assert end["result"]["record"]["usage"]["input_uncached_tokens"] == 150_000
    assert end["result"]["record"]["usage"]["output_tokens"] == 50
    kept = (bench.out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert kept.startswith(USAGE)
    assert (end["incidents"], bench.outcomes()) == ([], ["solved"])


def test_no_file_of_ours_is_open_in_the_arm(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    look = READ + (
        "import stat\nkinds = []\nfor fd in range(64):\n    try:\n"
        "        mode = os.fstat(fd).st_mode\n"
        "    except OSError:\n        continue\n    kinds.append((fd, stat.filemode(mode)[0]))\n"
        "print(kinds)\n"
    )

    bench.run(arm("one", look))

    seen = (bench.out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert seen == "[(0, 'p'), (1, 'p'), (2, 'p')]\n"


def test_the_copy_of_the_output_grows_while_the_arm_runs(tmp_path: Path) -> None:
    # A runner that is killed has no memory any more; the copy says what was printed until then.
    seen: list[bytes] = []

    def look(who: Any) -> None:
        wait_for(lambda: (tmp_path / "stdout").read_bytes() == b"first\n", "the first line")
        seen.append((tmp_path / "stdout").read_bytes())

    go(tmp_path, "import time\nprint('first', flush=True)\ntime.sleep(2)\nprint(2)", on_start=look)

    assert seen == [b"first\n"]
    assert (tmp_path / "stdout").read_bytes() == b"first\n2\n"


def test_a_copy_that_cannot_be_written_costs_nothing(tmp_path: Path) -> None:
    code = "import time\nprint('first', flush=True)\ntime.sleep(0.5)\nprint('x' * 1000)"

    # The system lets this runner write only 3 bytes into a file, and refuses the rest.
    said, errors = runner(tmp_path, code, largest_file=3).communicate(timeout=60)

    assert said == b"first\n" + b"x" * 1000 + b"\n", errors
    assert (tmp_path / "stdout").read_bytes() == b"fir"


def test_an_arm_that_leaves_nothing_costs_no_waiting(tmp_path: Path) -> None:
    began = time.monotonic()

    result = go(tmp_path, "print(1)")

    assert result.output_held is False
    assert time.monotonic() - began < 10
