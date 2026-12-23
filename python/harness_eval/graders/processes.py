"""Starts one program of a test run: clean environment, time and output limit, no leftovers."""

from __future__ import annotations

import os
import selectors
import signal
import subprocess
import time
from pathlib import Path
from typing import NamedTuple

OUTPUT_LIMIT = 8 << 20
CHUNK = 1 << 16


class RunnerError(RuntimeError):
    """The run says nothing about the answer: a tool is missing or does not work here."""


class Ran(NamedTuple):
    """`problem` says why the program was stopped, or is empty."""

    code: int
    text: str
    problem: str


def clean_env(workdir: Path) -> dict[str, str]:
    """Nothing of the caller's environment but PATH. HOME and TMPDIR are folders of this run."""
    for name in ("home", "tmp"):
        (workdir / name).mkdir(exist_ok=True)
    return {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(workdir / "home"),
        "TMPDIR": str(workdir / "tmp"),
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
    }


def run(args: list[str], cwd: Path, limit_s: float, env: dict[str, str], given: str = "") -> Ran:
    """Run a program in a process group of its own. The whole group ends with its time."""
    child = subprocess.Popen(
        args,
        cwd=cwd,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    assert child.stdin is not None and child.stdout is not None
    problem = ""
    output = bytearray()
    try:
        child.stdin.write(given.encode("utf-8"))
        child.stdin.close()
    except BrokenPipeError:
        problem = "ended before it read what to do"
    end = time.monotonic() + limit_s
    with selectors.DefaultSelector() as ready:
        ready.register(child.stdout, selectors.EVENT_READ)
        while not problem:
            left = end - time.monotonic()
            if left <= 0:
                problem = f"timed out after {limit_s:g} s"
            elif ready.select(left):
                part = os.read(child.stdout.fileno(), CHUNK)
                if not part:
                    break
                output += part
                if len(output) > OUTPUT_LIMIT:
                    problem = f"wrote more than {OUTPUT_LIMIT >> 20} MiB"
    if not problem:
        try:
            child.wait(max(0.0, end - time.monotonic()))
        except subprocess.TimeoutExpired:
            problem = f"timed out after {limit_s:g} s"
    if problem:
        # Not reaped yet, so the number of the group still belongs to this child.
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()
    child.stdout.close()
    return Ran(child.returncode, output.decode("utf-8", errors="replace"), problem)
