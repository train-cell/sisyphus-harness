"""A temporary home for a block, and the way a block runs in it.

The home is a folder that this check makes and removes after the run. It has a short path, because
the program opens a socket in it, and a system allows a socket only about a hundred letters. The
block gets a few variables and nothing else, so the keys and tokens of the owner stay out of it.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import signal
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from doc_check.brand import BRAND, REPO

SHORT = Path("/tmp")
# The kernel that was built for tests keeps keys in memory. One that was built for a person keeps
# them in the keychain of whoever runs this check, whatever the home is, and the program takes that
# one first when both are there. So a block is told which one, also when only the other is there.
TEST_KERNEL = {"HARNESS_KERNEL_BIN": str(REPO / ".cache/target/debug/harness-kernel")}


@dataclass(frozen=True)
class RunResult:
    """What a run gave: its exit code, its output, its home, whether it was stopped, and which
    programs it left at work."""

    exit_code: int | None
    output: str
    home: Path
    timed_out: bool
    left: tuple[str, ...] = ()


def clean_environment(home: Path) -> dict[str, str]:
    """Only the variables that a block needs. Nothing of the owner's shell is passed on."""
    return {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(home),
        "APP_HOME": str(home / BRAND["home_dir"]),
        "TMPDIR": str(home / "tmp"),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "NO_COLOR": "1",
        "TERM": "dumb",
        "DO_NOT_TRACK": "1",
        # This home goes with its block, so no program works on to keep its compiled code there.
        "NODE_DISABLE_COMPILE_CACHE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


def new_home(cache: Path | None = None) -> Path:
    """A new empty home, open to nobody else, in the given folder or else in the short `/tmp`."""
    if cache is not None:
        cache.mkdir(parents=True, exist_ok=True)
        folder = cache
    else:
        folder = SHORT if SHORT.is_dir() else Path(tempfile.gettempdir())
    home = Path(tempfile.mkdtemp(prefix="home-", dir=folder)).resolve()
    (home / "tmp").mkdir()
    return home


def remove_home(home: Path) -> None:
    # intentionally ignored: the folder was made by this check, and a leftover costs only disk space
    shutil.rmtree(home, ignore_errors=True)


def _words(argv: list[str]) -> list[str]:
    said = subprocess.run(argv, capture_output=True, text=True, check=False, cwd="/")
    return said.stdout.split()


def _name(pid: int) -> str:
    return " ".join(_words(["ps", "-o", "command=", "-p", str(pid)]))


def _of_session(session: int) -> list[int]:
    """The programs of a session that `execute` has begun, so each of them comes from its block."""
    found = []
    for pid in _words(["ps", "-axo", "pid="]):
        with contextlib.suppress(ProcessLookupError, PermissionError):
            if os.getsid(int(pid)) == session:
                found.append(int(pid))
    return found


def _end_what_is_left(session: int, home: Path) -> tuple[str, ...]:
    """Nobody has asked for a server that stays when the check has ended.

    A program with a session of its own cannot be told from one of a person who looks into this
    home. It is named, and not ended. The kernel is neither: each command starts one, and it ends
    when its home is gone."""
    ours = [name for pid in _of_session(session) if (name := _name(pid))]
    for force in (signal.SIGTERM, signal.SIGKILL):
        patience = time.monotonic() + 5
        for pid in _of_session(session):
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, force)
        while _of_session(session) and time.monotonic() < patience:
            time.sleep(0.1)
    lsof = ["lsof", "-w", "-n", "-P", "-t", "+D", str(home)]
    others = {int(pid) for pid in _words(lsof)} if shutil.which("lsof") else set()
    loose = [f"{name} (it is still there, as {pid})" for pid in others if (name := _name(pid))]
    kernel = TEST_KERNEL["HARNESS_KERNEL_BIN"]
    return tuple(name for name in (*ours, *loose) if not name.startswith(kernel))


def end_group(leader: int) -> None:
    """Only a group that this check started. If it ended in the same moment, nothing is left. macOS
    says "not permitted" of one that has ended and that nobody has waited for yet."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(leader, signal.SIGKILL)


def execute(
    argv: list[str],
    home: Path,
    timeout: float,
    at: Path | None = None,
    more: dict[str, str] | None = None,
) -> RunResult:
    """Runs argv in the home, or in the folder `at` with the same home, with `more` variables.
    After the timeout the whole group of it is killed. What works on after its end is ended too
    (`_end_what_is_left`).
    """
    process = subprocess.Popen(
        argv,
        cwd=home if at is None else at,
        env=clean_environment(home) | (more or {}),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    timed_out = False
    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        end_group(process.pid)
        output, _ = process.communicate()
    left = _end_what_is_left(process.pid, home)
    text = output.decode("utf-8", errors="replace") if output else ""
    return RunResult(process.returncode, text, home, timed_out, left)
