"""A folder with the code of one commit, and what somebody has made of it since.

Git leaves out what `.gitignore` names, and it knows no pipe and no empty folder. Whoever writes a
change could hide something there, so here the disk is read, and every name on it is looked at.
"""

from __future__ import annotations

import os
import stat
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import (
    FILE,
    LINK,
    PROGRAM,
    REPOSITORY,
    Entry,
    Git,
    Tree,
    blob_id,
)

NEW, GONE, CHANGED, MODE, STRANGE = "new", "gone", "changed", "mode", "strange"
# No file of a change is larger (`ERR_CHANGE_TOO_LARGE` in the kernel comes long before).
LARGEST: Final = 32 << 20


@dataclass(frozen=True, slots=True, order=True)
class Difference:
    """One path that is not as in the base. `strange`: a link, a repository inside of this one, or
    something that is no file at all."""

    path: str
    fate: str


def lay(git: Git, tree: Tree, folder: Path) -> None:
    """Writes the files of a commit into a new folder. A link stays a link."""
    folder.mkdir(mode=0o700)
    places: dict[str, list[str]] = {}
    for path, entry in tree.items():
        names = path.split("/")
        if entry.mode not in (FILE, PROGRAM, LINK) or not _is_inside(names):
            raise CoreError("ERR_BASE", f"the base has something that cannot be laid out: {path}")
        places.setdefault(entry.blob, []).append(path)
    for blob, data in git.blobs(places):
        for path in places.pop(blob, ()):
            put(folder / path, data, tree[path].mode)
    if places:
        raise CoreError("ERR_GIT", "the repository has not every file of the base")


def _is_inside(names: list[str]) -> bool:
    return not any(name in ("", ".", "..") or name.lower() == ".git" for name in names)


def put(place: Path, data: bytes, mode: str) -> None:
    place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if mode == LINK:
        place.symlink_to(os.fsdecode(data))
        return
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    with os.fdopen(os.open(place, flags, 0o600), "wb") as file:
        file.write(data)
        os.fchmod(file.fileno(), 0o755 if mode == PROGRAM else 0o644)


def look(folder: Path, base: Tree, outside: Collection[str] = ()) -> list[Difference]:
    """Everything that is not as in the base. `outside`: folders in which the tools of a check may
    write. A name of them counts only where it stands, and only as a folder of our own."""
    like = next(iter(base.values())).blob if base else "0" * 40
    found: list[Difference] = []
    seen: set[str] = set()
    waiting = [""]
    while waiting:
        above = waiting.pop()
        with os.scandir(folder / above) as entries:
            children = sorted(entries, key=lambda one: one.name)
        if not children and above and not _holds(base, above):
            # Nothing is in it, and yet it is there.
            found.append(Difference(above, STRANGE))
        for child in children:
            path = f"{above}/{child.name}" if above else child.name
            if path in outside:
                continue
            about = child.stat(follow_symlinks=False)
            if stat.S_ISDIR(about.st_mode):
                # A repository inside of this one hides what is in it from git.
                if child.name.lower() == ".git":
                    found.append(Difference(path, STRANGE))
                else:
                    waiting.append(path)
                continue
            seen.add(path)
            fate = _fate(Path(child.path), about, base.get(path), like)
            if fate is not None:
                found.append(Difference(path, fate))
    found += [Difference(path, GONE) for path in base if path not in seen]
    return sorted(found)


def _holds(base: Tree, folder: str) -> bool:
    return any(path.startswith(f"{folder}/") for path in base)


def _fate(place: Path, about: os.stat_result, known: Entry | None, like: str) -> str | None:
    if stat.S_ISLNK(about.st_mode):
        target = os.fsencode(place.readlink())
        is_same = known == Entry(LINK, blob_id(target, like))
        return None if is_same else STRANGE
    if not stat.S_ISREG(about.st_mode) or about.st_nlink > 1:
        return STRANGE
    if known is None:
        return NEW
    if known.mode in (LINK, REPOSITORY):
        return STRANGE
    if about.st_size > LARGEST or blob_id(place.read_bytes(), like) != known.blob:
        return CHANGED
    mode = PROGRAM if about.st_mode & 0o111 else FILE
    return None if mode == known.mode else MODE


def entry_of(place: Path, like: str) -> Entry:
    """A plain file as git would keep it."""
    about = place.lstat()
    if not stat.S_ISREG(about.st_mode) or about.st_size > LARGEST:
        raise CoreError("ERR_TREE", f"{place.name} is no file of a change")
    mode = PROGRAM if about.st_mode & 0o111 else FILE
    return Entry(mode, blob_id(place.read_bytes(), like))
