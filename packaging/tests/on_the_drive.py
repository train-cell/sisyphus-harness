"""Runs a real command of the packaging and writes down, in their order, the renames, the programs
it starts and what it gives to the drive. Python tells it (`sys.addaudithook`); nothing is replaced.

    python3.12 on_the_drive.py FILE COMMAND.py ARGUMENTS

`os.fsync` tells nobody. `F_FULLFSYNC` does, and the opening of a file only to flush it does too."""

from __future__ import annotations

import fcntl
import json
import os
import runpy
import sys
from pathlib import Path
from typing import Any

PACKAGING = Path(__file__).resolve().parents[1]
EVENTS: list[tuple[str, str, str]] = []
MACHINE = {"busy": False}


def path_of(descriptor: int) -> str:
    found: bytes = fcntl.fcntl(descriptor, fcntl.F_GETPATH, b"\0" * 1024)
    return found.rstrip(b"\0").decode("utf-8")


def heard(event: str, arguments: tuple[Any, ...]) -> None:
    if MACHINE["busy"]:
        return
    MACHINE["busy"] = True
    try:
        if event == "os.rename":
            EVENTS.append(("rename", os.path.realpath(arguments[0]), str(arguments[1])))
        elif event == "subprocess.Popen":
            EVENTS.append(("starts", str(arguments[0]), ""))
        elif event == "fcntl.fcntl" and arguments[1] == fcntl.F_FULLFSYNC:
            EVENTS.append(("drive", path_of(arguments[0]), ""))
        elif event == "open" and isinstance(arguments[0], str | os.PathLike):
            is_flush = arguments[1] is None and arguments[2] & os.O_ACCMODE == os.O_RDONLY
            writes = isinstance(arguments[1], str) and any(c in arguments[1] for c in "wxa")
            if is_flush or writes:
                name = os.path.realpath(arguments[0])
                EVENTS.append(("flushed" if is_flush else "written", name, ""))
    finally:
        MACHINE["busy"] = False


def main() -> None:
    where, script, *arguments = sys.argv[1:]
    sys.argv = [script, *arguments]
    sys.path.insert(0, str(PACKAGING))
    sys.addaudithook(heard)
    try:
        runpy.run_path(script, run_name="__main__")
    finally:
        MACHINE["busy"] = True
        Path(where).write_text(json.dumps(EVENTS), encoding="utf-8")


if __name__ == "__main__":
    main()
