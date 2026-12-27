"""Programs that go on in a new process while they are stopped (plan §11.3): none of them outlives
its attempt, and one that does is named.

Every process here has a random word of the test in its command, and ends with the test.
"""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.arena import bounded
from harness_eval.arena.bare_table import is_in_environment
from harness_eval.arena.isolate import new_mark
from harness_eval.arena.leftovers import find_marked, stop_recorded
from harness_eval.arena.processes import PROC, process_table
from tests.harness_eval.arena.arena_kit import few_processes, wait_for
from tests.harness_eval.arena.test_arena_bounded import RUNNER, go, runner
from tests.harness_eval.arena.test_arena_leftovers import BOMB, FLOOD, SLEEPERS, TAKE
from tests.harness_eval.arena.test_arena_processes import Started, started

__all__ = ["started"]

# Told to end, it goes on in a child with a session of its own.
AGAIN = (
    "import os, signal, sys, time\n"
    "def again(*_):\n    if os.fork() == 0:\n        os.setsid()\n"
    "    elif 'one' in sys.argv:\n        os._exit(0)\n"
    "signal.signal(signal.SIGTERM, again)\nopen(sys.argv[1], 'w').close()\n"
    "while True:\n    time.sleep(60)\n"
)
# It has nothing of ours but what `env` and `out` say, and the word in its command.
CHILD = (
    "import os, subprocess, sys, time\nnull = subprocess.DEVNULL\n"
    f"child = [sys.executable, '-c', {AGAIN!r}, os.path.abspath('ready'), {{word!r}}, {{more!r}}]\n"
    "def begin():\n    subprocess.Popen(child, cwd='/', env={env}, start_new_session=True,"
    " stdin=null, stdout={out}, stderr=null)\n"
    "    while not os.path.exists('ready'):\n        time.sleep(0.01)\n"
)
LEAVES = "time.sleep(1)\nif os.fork() == 0:\n    begin()\n    os._exit(0)\nos.wait()\n"


def running(word: str) -> list[int]:
    """The numbers of everything that has the word in its command."""
    said = subprocess.run(["ps", "-A", "-ww", "-o", "pid=,command="], capture_output=True)
    return [int(line.split()[0]) for line in said.stdout.splitlines() if word.encode() in line]


@pytest.fixture
def word() -> Iterator[str]:
    """A random word, the mark of the attempt too. What a red test leaves with it ends here."""
    one = new_mark()
    yield one
    # First they stand still, because some would start a new one for each that ends.
    for sign in ("-STOP", "-KILL"):
        told: set[int] = set()
        while new := set(running(one)) - told:
            command = ["/bin/kill", sign, *map(str, new)]
            subprocess.run(command, check=False, stderr=subprocess.DEVNULL)
            told |= new


def test_a_child_that_was_seen_does_not_go_on_as_an_unknown_one(tmp_path: Path, word: str) -> None:
    # Nothing but its parent says whose child the new one is, and that one is ending.
    code = CHILD.format(word=word, more="both", env="{}", out="null") + "begin()\ntime.sleep(60)"

    result = go(tmp_path, code, deadline_s=3.0)

    assert (tmp_path / "ready").exists()
    assert result.timed_out
    assert (result.not_stopped, running(word)) == ((), [])


@pytest.mark.parametrize("rounds", [None, 1])
def test_a_lost_child_that_goes_on_in_new_ones_is_stopped_or_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, word: str, rounds: int | None
) -> None:
    monkeypatch.setattr(bounded, "SAMPLE_S", 60)
    if rounds is not None:
        # stands in: a program that is so quick that it comes through all of the rounds
        monkeypatch.setattr(bounded, "ROUNDS", rounds)
    code = CHILD.format(word=word, more="one", env="os.environ", out="null") + LEAVES

    result = go(tmp_path, code, mark=word, env={"PATH": os.defpath, "HOME": f"/tmp/{word}/home"})

    assert result.exit_code == 0
    assert result.leftovers
    assert [process.pid for process in result.not_stopped] == running(word)
    assert bool(result.not_stopped) == (rounds == 1)


def test_what_a_lost_child_has_started_is_ours_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, word: str
) -> None:
    # The second one has nothing of ours itself, like every program of macOS. Its parent has.
    monkeypatch.setattr(bounded, "SAMPLE_S", 60)
    code = (
        "import os, subprocess, sys, time\ntime.sleep(1)\nnull = subprocess.DEVNULL\n"
        f"child = [sys.executable, '-c', 'import time; time.sleep(60)', {word!r}]\n"
        "if os.fork() == 0:\n    os.setsid()\n"
        "    subprocess.Popen(child, cwd='/', env={}, start_new_session=True, stdin=null,"
        " stdout=null, stderr=null)\n"
        "    nothing = os.open(os.devnull, os.O_RDWR)\n"
        "    for number in range(3):\n        os.dup2(nothing, number)\n"
        "    open('stays', 'w').close()\n    time.sleep(60)\n"
        "while not os.path.exists('stays'):\n    time.sleep(0.01)\n"
    )

    result = go(tmp_path, code, mark=word, env={"PATH": os.defpath, "HOME": f"/tmp/{word}/home"})

    assert result.exit_code == 0
    assert len(result.leftovers) == 2
    assert (result.not_stopped, running(word)) == ((), [])


def test_ctrl_c_stops_a_lost_child_that_only_has_our_output(tmp_path: Path, word: str) -> None:
    code = CHILD.format(word=word, more="one", env="{}", out="None") + LEAVES
    # The runner does not look so often here, so it has not seen whose child it is.
    start = f"from harness_eval.arena import bounded\nbounded.SAMPLE_S = 60\n{RUNNER}"
    ours = runner(tmp_path, code + "open('left', 'w').close()\ntime.sleep(60)", start=start)
    wait_for((tmp_path / "left").exists, "the child without a parent")
    assert running(word)

    ours.send_signal(signal.SIGINT)
    ours.communicate(timeout=60)

    assert ours.returncode == -signal.SIGINT
    assert running(word) == []


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
@pytest.mark.parametrize("child", [SLEEPERS, BOMB], ids=["one takes all", "each one takes more"])
def test_a_flood_does_not_outlive_the_next_start_of_a_runner_that_was_killed(
    tmp_path: Path, word: str, child: str
) -> None:
    (tmp_path / word).mkdir()
    flood = f"# {word}\n{FLOOD}os.setsid() if os.fork() == 0 else time.sleep(60)\n"
    flood += TAKE.format(child=child)
    start = (
        f"import os, sys\nos.environ['HOME'] = {str(tmp_path / word)!r}\n"
        f"os.execv(sys.executable, [sys.executable, '-c', {flood!r}])"
    )

    with few_processes():
        ours = runner(tmp_path, start)
        wait_for((tmp_path / "full").exists, "the flood")
        ours.kill()
        ours.communicate()
        incidents = stop_recorded([], word, 0.3)

    assert running(word) == []
    assert len(incidents) == 1
    assert incidents[0].startswith("processes of the interrupted attempt were stopped")


# It goes on in itself: the number and the start stay, and the environment is built anew each time.
ANEW = "import os, sys\nos.execv(sys.executable, [sys.executable, '-S', '-c', os.environ['CODE']])"


def test_one_that_is_just_becoming_another_program_shows_whose_it_is(
    started: Started, word: str
) -> None:
    proc = started(
        [sys.executable, "-S", "-c", ANEW], env={"HOME": f"/x/{word}/home", "CODE": ANEW}
    )
    end = time.monotonic() + 1.5
    said = set()

    while time.monotonic() < end:
        said.add(is_in_environment(PROC, proc.pid, word))

    assert said == {True}


@pytest.mark.parametrize("mark", ["", "home", "attempt-"])
def test_a_word_that_is_no_random_name_finds_nobody(mark: str) -> None:
    # An empty one stands in the HOME of every program of the person.
    with pytest.raises(ValueError, match="no random name"):
        find_marked(process_table(), mark)
