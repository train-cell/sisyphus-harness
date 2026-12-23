"""Programs of others: started without a shell, with a clean environment, a deadline and a limit
for what they say. What they started ends with them."""

from __future__ import annotations

import os
import resource
import signal
import subprocess
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final

SEARCH: Final = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin"
OUTPUT: Final = 4 * 1024 * 1024
FILE_BYTES: Final = 256 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class Ran:
    code: int
    out: str
    # "" when it ended by itself.
    stopped: str = ""


def _limits() -> None:
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_BYTES, FILE_BYTES))


def run(command: Sequence[str], folder: Path, seconds: float, **more: str) -> Ran:
    """Runs a program in `folder`, which is also its home and its place for temporary files. Paths
    in `command` are whole, so none of them can be read as an option."""
    environment = {
        "PATH": SEARCH, "HOME": str(folder), "TMPDIR": str(folder), "LANG": "en_US.UTF-8",
        "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", **more,
    }  # fmt: skip
    output = folder / "output.txt"
    with output.open("wb") as out:
        child = subprocess.Popen(
            command,
            cwd=folder,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            preexec_fn=_limits,
        )
        stopped = ""
        try:
            child.wait(seconds)
        except subprocess.TimeoutExpired:
            stopped = f"it took more than {seconds:.0f} s"
        finally:
            # The number of the group is still that of our child: it was not collected yet, or
            # something that it left holds the group.
            with suppress(ProcessLookupError, PermissionError):
                os.killpg(child.pid, signal.SIGKILL)
            child.wait()
    with output.open("rb") as said:
        text = said.read(OUTPUT + 1)
    if len(text) > OUTPUT:
        return Ran(child.returncode, "", "it said too much")
    return Ran(child.returncode, text.decode("utf-8", "replace"), stopped)
