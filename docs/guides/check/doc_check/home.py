"""A temporary home for a block, and the way a block runs in it.

The home is a folder that this check makes inside its cache and removes after the run. The block
gets a few variables and nothing else, so the keys and tokens of the owner stay out of it.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import signal
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class RunResult:
    """What a run gave: its exit code, its output, its home, and whether it was stopped."""

    exit_code: int | None
    output: str
    home: Path
    timed_out: bool


def clean_environment(home: Path) -> dict[str, str]:
    """Only the variables that a block needs. Nothing of the owner's shell is passed on."""
    return {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(home),
        "APP_HOME": str(home / ".sisyphus"),
        "TMPDIR": str(home / "tmp"),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "NO_COLOR": "1",
        "TERM": "dumb",
        "DO_NOT_TRACK": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


def new_home(cache: Path) -> Path:
    """A new empty home inside the cache of the check."""
    cache.mkdir(parents=True, exist_ok=True)
    home = Path(tempfile.mkdtemp(prefix="home-", dir=cache))
    (home / "tmp").mkdir()
    return home


def remove_home(home: Path) -> None:
    # intentionally ignored: the folder was made by this check, and a leftover costs only disk space
    shutil.rmtree(home, ignore_errors=True)


def execute(argv: list[str], home: Path, timeout: float) -> RunResult:
    """Runs argv in the home. After the timeout the whole group of it is killed, and only that."""
    process = subprocess.Popen(
        argv,
        cwd=home,
        env=clean_environment(home),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    timed_out = False
    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        # Only the group that this check started. If it ended in the same moment, nothing is left.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        output, _ = process.communicate()
    text = output.decode("utf-8", errors="replace") if output else ""
    return RunResult(process.returncode, text, home, timed_out)
