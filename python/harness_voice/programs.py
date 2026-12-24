"""Programs of others: started without a shell and without a network, with a clean environment, and
with limits of time, memory and size. What they started ends with them, and all of it ends with the
voice (`guard.py`)."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_voice import wall

SEARCH: Final = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin"
OUTPUT: Final = 4 * 1024 * 1024
FILE_BYTES: Final = 256 * 1024 * 1024
_GUARD: Final = str(Path(__file__).with_name("guard.py"))


@dataclass(frozen=True, slots=True)
class Ran:
    code: int
    out: str
    # "" when it ended by itself.
    stopped: str = ""


def run(command: Sequence[str], folder: Path, seconds: float, *, memory: int = 0) -> Ran:
    """Runs a program in `folder`, which is also its home and its place for temporary files. Paths
    in `command` are whole, so none of them can be read as an option. `memory` is in bytes, and 0
    means that the size is not known before: a model takes what it needs."""
    walled = [*wall.needed(), *command]
    environment = {
        "PATH": SEARCH, "HOME": str(folder), "TMPDIR": str(folder), "LANG": "en_US.UTF-8",
        "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
    }  # fmt: skip
    output = folder / "output.txt"
    # The guard sees the end of this process when the last holder of `held` is gone.
    lifeline, held = os.pipe()
    answer, says = os.pipe()
    stopped = ""
    try:
        try:
            with output.open("wb") as out:
                child = subprocess.Popen(
                    [sys.executable, "-I", "-S", _GUARD,
                     *map(str, (lifeline, says, memory, FILE_BYTES)), *walled],
                    cwd=folder, env=environment, pass_fds=(lifeline, says), start_new_session=True,
                    stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.DEVNULL,
                )  # fmt: skip
        finally:
            os.close(lifeline)
            os.close(says)
        try:
            child.wait(seconds)
        except subprocess.TimeoutExpired:
            stopped = f"it took more than {seconds:.0f} s"
        finally:
            if child.returncode is None:
                # The guard was not collected yet, so the number of the group is still ours.
                with suppress(ProcessLookupError, PermissionError):
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait()
        code, _, why = os.read(answer, 256).decode().partition(" ")
    finally:
        os.close(held)
        os.close(answer)
    stopped = stopped or why or ("" if code else "it was ended from outside")
    with output.open("rb") as said:
        text = said.read(OUTPUT + 1)
    if len(text) > OUTPUT:
        return Ran(int(code or -1), "", "it said too much")
    return Ran(int(code or -1), text.decode("utf-8", "replace"), stopped)
