"""Names of files on the disk of a person: which ones may not come in, and which two are one file.

A disk of macOS does not tell `a` from `A`, nor the two ways in which Unicode writes `é`. A release
comes from a computer that may do so.
"""

from __future__ import annotations

import os
import re
import unicodedata
from collections.abc import Collection, Iterable, Mapping
from pathlib import Path, PurePosixPath
from typing import Final

from harness_eval.core.objects import REPOSITORY, Entry

from harness_evolve.overlay.refusals import Refused

# In the checkout, because only there a file can be exchanged in one step.
FOLDER: Final = ".harness-switch"
# HFS does not see these letters in a name, so `.g<U+200C>it` would be the folder of git.
_UNSEEN: Final = re.compile("[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]")


def refuse_unsafe(checkout: Path, new: Mapping[str, Entry], paths: list[str]) -> None:
    """What may not come into the files of a person. `paths`: what of the new state is new here."""
    refuse_repositories({path: new[path] for path in paths if path in new})
    for path in paths:
        if not is_safe(path):
            raise Refused("ERR_INVALID_RELEASE_FILE", repr(path))
    # Here `a` and `A` are one file. The second one would be written over the first, or through it
    # to somewhere else when the first is a link.
    if (checkout / ".GIT").exists() and (doubled := _same_on_disk(new)):
        raise Refused("ERR_INVALID_RELEASE_FILE", *doubled)


def refuse_repositories(tree: Mapping[str, Entry]) -> None:
    """Git holds only the number of a commit of it, so nobody could lay out its files."""
    for path, entry in tree.items():
        if entry.mode == REPOSITORY:
            raise Refused("ERR_INVALID_RELEASE_FILE", f"{path} (a repository of its own)")


def _same_on_disk(paths: Iterable[str]) -> list[str]:
    """Paths with another spelling of the same file or folder beside them."""
    spelled: dict[str, str] = {}
    found: list[str] = []
    for path in sorted(paths):
        ways = [path, *(str(way) for way in PurePosixPath(path).parents)]
        others = [spelled.setdefault(plain_path(way), way) for way in ways]
        if others != ways:
            found.append(path)
    return found


def is_safe(path: str) -> bool:
    """Git refuses these names too when it writes files, and here it does not write them."""
    names = [_plain(name) for name in path.replace("\\", "/").split("/")]
    ours = (".git", "git~1", "", ".", "..")
    return names[0] != FOLDER and not any(name in ours for name in names)


def _plain(name: str) -> str:
    return unicodedata.normalize("NFC", _UNSEEN.sub("", name)).casefold().rstrip(" .") or name


def plain_path(path: str) -> str:
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", path).casefold())


def is_named(root: Path, path: str) -> bool:
    """The folders have exactly these names. A disk that does not tell `a` from `A` finds a file
    also under a name that it does not have."""
    folder = root
    for name in path.split("/"):
        if all(one.name != name for one in folder.iterdir()):
            return False
        folder /= name
    return True


def spell(root: Path, folder: Path) -> None:
    """Gives the folders on the way the letters that they have here. Something that git does not
    know can stand in one of them, and then it does not go away and come again by itself."""
    way = root
    for name in folder.relative_to(root).parts:
        there = {one.name for one in way.iterdir()}
        if name not in there:
            for other in there:
                if plain_path(other) == plain_path(name):
                    (way / other).rename(way / name)
        way /= name


def is_folder(place: Path) -> bool:
    return place.is_dir() and not place.is_symlink()


def left_in(root: Path, path: str, gone: Collection[str]) -> str | None:
    """Something in this folder that does not go away with the files `gone` (their plain paths), so
    the folder cannot become a file. An empty folder of a person is something too."""
    for at, folders, names in os.walk(root / path):
        here = Path(at).relative_to(root).as_posix()
        files = [*names, *(name for name in folders if (Path(at) / name).is_symlink())]
        for name in sorted(files):
            if plain_path(f"{here}/{name}") not in gone:
                return f"{here}/{name}"
        if not folders and not names:
            return here
    return None
