"""Notices writes outside the attempt folder: a look at the watched folders before and after."""

from __future__ import annotations

import os
import stat
from collections.abc import Iterable, Mapping
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.rights import stands

# Kind, size, modification time, change time and number of the file. A program can set the
# modification time back; the change time it cannot, and a change of the rights moves it too.
Entry = tuple[str, int, int, int, int]


def snapshot(
    paths: Iterable[Path], *, skip: Iterable[Path] = (), gaps: bool = False
) -> dict[str, Entry]:
    """Every entry below the given folders. Links are not followed. `skip` names files that the
    runner itself writes. What cannot be read is an error, never a quiet gap. With `gaps` it is
    missing in the answer: compared with an earlier look, all of it has changed."""
    skipped = {str(path) for path in skip}
    found: dict[str, Entry] = {}

    def note(path: Path) -> None:
        try:
            found[str(path)] = _entry(path)
        except OSError as error:
            if not gaps:
                _unreadable(error)

    for base in paths:
        if not stands(base):
            continue
        note(base)
        for folder, names, files in os.walk(
            base, followlinks=False, onerror=None if gaps else _unreadable
        ):
            for name in (*names, *files):
                path = Path(folder) / name
                if str(path) not in skipped:
                    note(path)
    return found


def folders_in(entries: Mapping[str, Entry]) -> list[Path]:
    return [Path(path) for path, entry in entries.items() if entry[0] == "d"]


def _unreadable(error: OSError) -> None:
    raise ArenaError("ERR_WATCH_UNREADABLE", f"a watched folder cannot be read: {error}")


def _entry(path: Path) -> Entry:
    info = os.lstat(path)
    if stat.S_ISDIR(info.st_mode):
        # A folder's times change whenever an entry is added, so its rights stand here instead.
        return ("d", info.st_mode, 0, 0, info.st_ino)
    kind = "l" if stat.S_ISLNK(info.st_mode) else "f"
    return (kind, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino)


def changed(before: Mapping[str, Entry], after: Mapping[str, Entry]) -> list[str]:
    """Paths that were added, removed or changed, sorted."""
    return sorted(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))
