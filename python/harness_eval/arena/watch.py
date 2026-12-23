"""Notices writes outside the attempt folder: a look at the watched folders before and after."""

from __future__ import annotations

import os
import stat
from collections.abc import Iterable, Mapping
from pathlib import Path

from harness_eval.arena.errors import ArenaError

# Kind, rights, size, modification time, change time and number of the file. A program can set the
# modification time back; the change time it cannot.
Entry = tuple[str, int, int, int, int, int]


def snapshot(paths: Iterable[Path], *, skip: Iterable[Path] = ()) -> dict[str, Entry]:
    """Every entry below the given folders. Links are not followed. A folder that cannot be read
    is an error, never a quiet gap. `skip` names files that the runner itself writes."""
    skipped = {str(path) for path in skip}
    found: dict[str, Entry] = {}
    for base in paths:
        if not os.path.lexists(base):
            continue
        found[str(base)] = _entry(base)
        for folder, names, files in os.walk(base, followlinks=False, onerror=_unreadable):
            for name in (*names, *files):
                path = Path(folder) / name
                if str(path) not in skipped:
                    found[str(path)] = _entry(path)
    return found


def _unreadable(error: OSError) -> None:
    raise ArenaError("ERR_WATCH_UNREADABLE", f"a watched folder cannot be read: {error}")


def _entry(path: Path) -> Entry:
    info = os.lstat(path)
    if stat.S_ISDIR(info.st_mode):
        # A folder's times change whenever an entry is added, so only the folder itself counts.
        return ("d", info.st_mode, 0, 0, 0, info.st_ino)
    kind = "l" if stat.S_ISLNK(info.st_mode) else "f"
    times = (info.st_mtime_ns, info.st_ctime_ns)
    return (kind, info.st_mode, info.st_size, *times, info.st_ino)


def changed(before: Mapping[str, Entry], after: Mapping[str, Entry]) -> list[str]:
    """Paths that were added, removed or changed, sorted."""
    return sorted(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))
