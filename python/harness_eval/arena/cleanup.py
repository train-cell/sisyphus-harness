"""Removes a folder in which an arm could do what it wanted: read-only and immutable files, access
lists, links, special files, and folders so deep that no path reaches them."""

from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.rights import stands, unlock

# The system refuses longer paths. Deeper folders are first moved up, piece by piece.
LONG_PATH = 700


def remove_tree(root: Path) -> None:
    """Remove a folder, or whatever stands in its place. Links are removed, never followed."""
    if not stands(root):
        return
    try:
        if not stat.S_ISDIR(unlock(str(root)).st_mode):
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
    waiting = [str(root)]
    moved = 0
    while waiting:
        folder = waiting.pop()
        with os.scandir(folder) as entries:
            children = list(entries)
        for child in children:
            unlock(child.path)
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


def make_way(path: Path) -> None:
    """Clear the place of a file of ours. An arm can put a folder or a link there, or lock the file
    so that nobody replaces it."""
    if stands(path) and not stat.S_ISREG(unlock(str(path)).st_mode):
        remove_tree(path)


def set_aside(folder: Path, base: Path) -> Path:
    """Move a folder that cannot be removed out of the way of the next attempt. Nobody but its
    owner can open the place, and the place is named in the report."""
    aside = base / f"aside-{folder.name}"
    aside.mkdir(mode=0o700)
    target = aside / folder.name
    unlock(str(folder))  # a folder that is shut cannot be moved either
    folder.rename(target)
    aside.chmod(0)
    return target
