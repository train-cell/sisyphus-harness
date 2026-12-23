"""The folders that a run stands on: the folder of the run, the temporary base, the results, the
suite, and every folder above them that belongs to this user.

An arm runs as the same user, so it can take the rights of these folders away. Every later attempt
would then break before it began, and it would look like a fault of its arm. So the runner notes
how they are, and looks right after each program: what changed was the doing of that program, and it
is put back.
"""

from __future__ import annotations

import os
import stat
import sys
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.rights import IMMUTABLE, access_list, give_access_list, stands, unlock

CODE = "ERR_FOLDER_CHANGED"


@dataclass(frozen=True)
class _Footing:
    """A folder as it should be. `place` tells the same folder from another one of its name."""

    place: tuple[int, int]
    mode: int
    marks: int
    entries: str | None


def _footing(path: Path) -> _Footing:
    info = path.lstat()
    marks = info.st_flags & IMMUTABLE if sys.platform == "darwin" else 0
    return _Footing((info.st_dev, info.st_ino), info.st_mode, marks, access_list(path))


def _put_back(path: Path, was: _Footing) -> None:
    unlock(str(path))
    path.chmod(stat.S_IMODE(was.mode))
    if was.entries is not None:
        give_access_list(path, was.entries)
    if sys.platform == "darwin" and was.marks:
        os.chflags(path, was.marks)


def _same_place(path: Path, was: _Footing) -> bool:
    try:
        info = path.lstat()
    except PermissionError:
        return True  # it denies the look; its folder is in order, so it is worth a try
    return (info.st_dev, info.st_ino) == was.place


class Ground:
    def __init__(self) -> None:
        self._was: dict[Path, _Footing] = {}

    def stand_on(self, *folders: Path) -> None:
        """Note these folders and the ones above them. What was noted before stays as it was then:
        how a folder is now may already be the doing of somebody."""
        old, self._was = self._was, {}
        for place in {place for folder in folders for place in (folder, *folder.parents)}:
            if not stands(place) or place.lstat().st_uid != os.getuid():
                continue
            was = old.get(place)
            self._was[place] = was if was and _same_place(place, was) else _footing(place)

    def mend(self) -> list[str]:
        """Put back what changed, and return one incident for each folder. The upper ones come
        first, because nobody reaches a folder below one that is shut."""
        said: list[str] = []
        gone: set[Path] = set()
        for path, was in sorted(self._was.items(), key=lambda item: len(item[0].parts)):
            try:
                if _footing(path) == was:
                    continue
            except (FileNotFoundError, NotADirectoryError):
                del self._was[path]
                if gone.isdisjoint(path.parents):  # what stood below it went with it
                    said.append(f"{CODE}: {path}: it is gone")
                gone.add(path)
                continue
            except OSError:
                # intentionally ignored: it denies the look, so it was changed; that is said below
                pass
            if not _same_place(path, was):
                del self._was[path]
                gone.add(path)
                said.append(f"{CODE}: {path}: another thing stands in its place")
                continue
            try:
                _put_back(path, was)
                end = "they were put back"
            except OSError as error:
                # Said once. The next program is not to blame for it.
                del self._was[path]
                end = f"they cannot be put back: {error.strerror}"
            said.append(f"{CODE}: {path}: its rights were changed; {end}")
        return said
