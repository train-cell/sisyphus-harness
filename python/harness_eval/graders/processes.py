"""Starts one program of a test run: clean environment, time and output limit, no leftovers."""

from __future__ import annotations

import os
import selectors
import signal
import subprocess
import sys
import time
from contextlib import suppress
from pathlib import Path
from typing import NamedTuple

OUTPUT_LIMIT = 8 << 20
FILE_LIMIT = 64 << 20
# Sets the limit for the size of one file, and then becomes the program. This is a program of its
# own because code between fork and exec is not safe with threads, and because the shells do not
# agree on the unit of `ulimit`. A lower limit of the caller stays. The two signals are the ones
# that Python ignores, which the next program would inherit.
START = """import os, resource, signal, sys
size = int(sys.argv[1])
hard = resource.getrlimit(resource.RLIMIT_FSIZE)[1]
size = hard if hard != resource.RLIM_INFINITY and hard < size else size
resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
signal.signal(signal.SIGPIPE, signal.SIG_DFL)
signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
os.execv(sys.argv[2], sys.argv[2:])
"""
# It runs outside of the wall, and what it prints counts as a report of the judged code. So it reads
# nothing that somebody could have put there: no settings, no packages of the user, and no compiled
# file, because nothing lies below this prefix. Python then compiles its own library, in 15 ms.
START_COMMAND = ("-I", "-S", "-B", "-X", "pycache_prefix=/dev/null", "-c", START, str(FILE_LIMIT))
CHUNK = 1 << 16
# With summer time: in UTC an answer that counts the seconds of a day looks right. It is a name,
# because Node takes no other form (`EET-2EEST,M3.5.0/3,M10.5.0/4`) and then uses the zone of the
# machine.
ZONE = "Europe/Athens"


class RunnerError(RuntimeError):
    """The run says nothing about the answer: a tool is missing or does not work here."""


class Ran(NamedTuple):
    """`problem` says why the program was stopped, or is empty."""

    code: int
    text: str
    problem: str


def clean_env(workdir: Path) -> dict[str, str]:
    """Nothing of the caller's environment. HOME and TMPDIR are folders of this run."""
    for name in ("home", "tmp"):
        (workdir / name).mkdir(exist_ok=True)
    return {
        "PATH": "/usr/bin:/bin",
        "HOME": str(workdir / "home"),
        "TMPDIR": str(workdir / "tmp"),
        "LC_ALL": "C.UTF-8",
        "TZ": ZONE,
    }


def run(args: list[str], cwd: Path, limit_s: float, env: dict[str, str]) -> Ran:
    """Run a program in a process group of its own, with a limit for its time, its output and the
    size of a file. The whole group ends with its time."""
    child = subprocess.Popen(
        [str(Path(sys.executable).resolve()), *START_COMMAND, *args],
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    assert child.stdout is not None
    problem = ""
    output = bytearray()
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
        # Not reaped yet, so the number of the group still belongs to this child. macOS refuses the
        # signal when all of the group has already ended.
        with suppress(PermissionError, ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait()
    child.stdout.close()
    return Ran(child.returncode, output.decode("utf-8", errors="replace"), problem)
