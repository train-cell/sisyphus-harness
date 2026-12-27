"""A long command that another program started ends with it, also when that program was killed and
could tell nobody. The commands here are real processes; a closed pipe is what a killed parent
leaves behind."""

from __future__ import annotations

import signal
import subprocess
import sys
from pathlib import Path

import pytest

LIMIT_S = 60.0
# Hears the interrupt and goes on. The time that is left to it is a short one here.
DEAF = """
import sys, time
from harness_memory import long_command

long_command.LAST_S = 1.0

def main(given):
    print("begun", flush=True)
    while True:
        try:
            time.sleep(60)
        except KeyboardInterrupt:
            print("told to end", flush=True)

long_command.begin("tied_program", ("long",), main)
"""
# `long` is a command that lets others work, so its arguments go through a pipe and the program
# starts itself again. The input has to survive that.
PROGRAM = """
import sys, time
from harness_memory.long_command import begin

def main(given):
    print("begun", *given, flush=True)
    try:
        time.sleep(60 if "wait" in given else 0)
    except KeyboardInterrupt:
        print("told to end", flush=True)
        return 130
    return 0

begin("tied_program", ("long",), main)
"""


def _start(folder: Path, *words: str, text: str = PROGRAM) -> subprocess.Popen[str]:
    (folder / "tied_program.py").write_text(text, encoding="utf-8")
    return subprocess.Popen(
        [sys.executable, "-m", "tied_program", *words],
        cwd=folder,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )


@pytest.mark.parametrize("command", ["short", "long"])
def test_a_tied_command_ends_when_the_program_that_started_it_is_gone(
    tmp_path: Path, command: str
) -> None:
    with _start(tmp_path, command, "wait", "--stop-when-stdin-closes") as program:
        assert program.stdout is not None
        assert program.stdin is not None
        try:
            # The command itself never sees the word: its own arguments are what is left.
            assert program.stdout.readline() == f"begun {command} wait\n"
            program.stdin.close()
            assert program.stdout.readline() == "told to end\n"
            assert program.wait(LIMIT_S) == 130
        finally:
            program.kill()


def test_a_command_that_is_not_tied_does_not_look_at_its_input(tmp_path: Path) -> None:
    program = _start(tmp_path, "long")
    try:
        said, _ = program.communicate(timeout=LIMIT_S)
    finally:
        program.kill()
    assert (program.returncode, said) == (0, "begun long\n")


def test_a_tied_command_that_does_not_listen_ends_too_because_nobody_is_left_to_kill_it(
    tmp_path: Path,
) -> None:
    with _start(tmp_path, "short", "--stop-when-stdin-closes", text=DEAF) as program:
        assert program.stdout is not None
        assert program.stdin is not None
        try:
            assert program.stdout.readline() == "begun\n"
            program.stdin.close()
            assert program.stdout.readline() == "told to end\n"
            assert program.wait(20) == -signal.SIGKILL
        finally:
            program.kill()
