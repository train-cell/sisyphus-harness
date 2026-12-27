"""A kernel that a test program starts does not outlive that program, however the program ends.
The program runs as a child interpreter whose code is given on the command line, so no file is
written. It starts a kernel through the test support and prints the kernel's pid; then it either
exits, or waits until it is killed with SIGKILL, which runs no exit handler. In both cases the
kernel must be gone a few seconds later. This is the same test as
packages/protocol/test/client/kernel-exit.test.ts."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from tests.harness_protocol.client_support import (
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)

PYTHON_ROOT = Path(__file__).resolve().parents[2]

START = (
    "from pathlib import Path\n"
    "from tests.harness_protocol.client_support import start_kernel\n"
    "child = start_kernel(Path({home!r}))\n"
    'print("kernel", child.pid, flush=True)\n'
)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _expect_gone(pid: int) -> None:
    until = time.monotonic() + 5
    while _alive(pid) and time.monotonic() < until:
        time.sleep(0.025)
    assert not _alive(pid)


def _env() -> dict[str, str]:
    return {**os.environ, "PYTHONPATH": str(PYTHON_ROOT)}


def test_a_kernel_a_program_starts_is_killed_when_the_program_exits() -> None:
    home = make_home()
    try:
        prepare_tokens(home)
        program = subprocess.run(
            [sys.executable, "-c", START.format(home=str(home))],
            cwd=PYTHON_ROOT,
            env=_env(),
            capture_output=True,
            text=True,
            timeout=60,
            check=True,
        )
        pid = int(program.stdout.split()[1])
        assert pid > 0
        _expect_gone(pid)
    finally:
        remove_homes()


def test_a_kernel_a_program_starts_is_killed_when_the_program_is_killed_with_sigkill() -> None:
    home = make_home()
    process: subprocess.Popen[str] | None = None
    try:
        prepare_tokens(home)
        process = subprocess.Popen(
            [sys.executable, "-c", START.format(home=str(home)) + "time.sleep(600)\n"],
            cwd=PYTHON_ROOT,
            env=_env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        assert process.stdout is not None
        pid = int(process.stdout.readline().split()[1])
        assert pid > 0
        process.kill()
        process.wait()
        _expect_gone(pid)
    finally:
        if process is not None and process.poll() is None:
            process.kill()
            process.wait()
        remove_homes()


def test_a_kernel_that_cannot_start_tells_why() -> None:
    home = make_home()
    try:
        (home / "run").write_text("a file where the kernel needs a folder", encoding="utf-8")
        with pytest.raises(RuntimeError, match=r"with code 3: harness-kernel: .+"):
            start_kernel(home)
    finally:
        remove_homes()
