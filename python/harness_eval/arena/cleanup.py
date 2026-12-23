"""Removes a folder in which an arm could do what it wanted: read-only and immutable files, links,
special files, and folders so deep that no path reaches them."""

from __future__ import annotations

import os
import shutil
import stat
import sys
from pathlib import Path

from harness_eval.arena.errors import ArenaError

# The system refuses longer paths. Deeper folders are first moved up, piece by piece.
LONG_PATH = 700
IMMUTABLE = stat.UF_IMMUTABLE | stat.UF_APPEND


def _unlock(path: str, info: os.stat_result) -> None:
    """Take away what keeps an owner from removing a file: on macOS a mark, and missing rights."""
    if sys.platform == "darwin" and info.st_flags & IMMUTABLE:
        os.chflags(path, 0, follow_symlinks=False)
    if stat.S_ISDIR(info.st_mode) and info.st_mode & 0o700 != 0o700:
        Path(path).chmod(0o700)


def remove_tree(root: Path) -> None:
    """Remove a folder. Links are removed, never followed."""
    if not os.path.lexists(root):
        return
    try:
        if root.is_symlink():  # an arm put a link in the place of its folder
            root.unlink()
            return
        _flatten(root)
        shutil.rmtree(root)
    except OSError as error:
        raise ArenaError(
            "ERR_CLEANUP_FAILED", f"{root.name} could not be removed: {error.strerror}"
        ) from error


def _flatten(root: Path) -> None:
    """Unlock everything below the root, and move folders up that lie too deep to be reached."""
    _unlock(str(root), root.lstat())
    waiting = [str(root)]
    moved = 0
    while waiting:
        folder = waiting.pop()
        with os.scandir(folder) as entries:
            children = list(entries)
        for child in children:
            _unlock(child.path, child.stat(follow_symlinks=False))
            if not child.is_dir(follow_symlinks=False):
                continue
            path = child.path
            if len(os.fsencode(path)) > LONG_PATH:
                moved += 1
                path = str(root / f"moved-up-{moved}")
                while os.path.lexists(path):
                    path += "-"
                Path(child.path).rename(path)
            waiting.append(path)


def set_aside(folder: Path, base: Path) -> Path:
    """Move a folder that cannot be removed out of the way of the next attempt. Nobody but its
    owner can open the place, and the place is named in the report."""
    aside = base / f"aside-{folder.name}"
    aside.mkdir(mode=0o700)
    target = aside / folder.name
    folder.rename(target)
    aside.chmod(0)
    return target
