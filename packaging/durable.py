"""Writes that a loss of power leaves whole (plan section 16.6, review point 13).

On macOS `fsync` gives the bytes to the drive and does not wait until they lie on it. `F_FULLFSYNC`
waits, for everything that the drive was given before. So one of them after many `fsync` is enough.
"""

from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path
from typing import Any

from contents import Refused


def _to_the_drive(descriptor: int, *, waits: bool) -> None:
    os.fsync(descriptor)
    whole = getattr(fcntl, "F_FULLFSYNC", None)
    if waits and whole is not None:
        try:
            fcntl.fcntl(descriptor, whole)
        except OSError:
            # intentionally ignored: a disk of the network knows no such order, and fsync has worked
            return


def flush(path: Path, *, waits: bool = True) -> None:
    """A file or a folder: its bytes, or its names, are on the drive when this returns."""
    descriptor = os.open(path, os.O_RDONLY)
    try:
        _to_the_drive(descriptor, waits=waits)
    finally:
        os.close(descriptor)


def flush_tree(folder: Path) -> int:
    """Every file and every folder below `folder`, and `folder` last. Returns how many."""
    count = 0
    for root, _folders, files in os.walk(folder, topdown=False, followlinks=False):
        for name in files:
            path = Path(root) / name
            if not path.is_symlink():
                flush(path, waits=False)
                count += 1
        flush(Path(root), waits=False)
        count += 1
    flush(folder)
    return count


def take_the_name(temporary: Path, final: Path) -> None:
    """Gives a finished file its name. After a loss of power there is the old one or the new one."""
    flush(temporary)
    temporary.replace(final)
    flush(final.parent)


def write_json(path: Path, data: dict[str, Any]) -> None:
    temporary = path.with_name(path.name + ".partial")
    text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    temporary.write_text(text, encoding="utf-8")
    take_the_name(temporary, path)


def read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise Refused("ERR_RECORD", f"{path} does not read: {error}") from error
    if not isinstance(data, dict):
        raise Refused("ERR_RECORD", f"{path} does not hold what this program writes there")
    return data


def remove(path: Path) -> None:
    """Takes a name away for good, also after a loss of power."""
    path.unlink(missing_ok=True)
    flush(path.parent)
