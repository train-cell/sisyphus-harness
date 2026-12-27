"""Removes a folder in which an arm could do what it wanted: read-only and immutable files, access
lists, links, special files, and folders so deep that no path reaches them."""

from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.rights import stands, unlock

# Deeper folders are first moved up, piece by piece.
LONG_PATH = 700
# The bytes of the longest path that the system takes.
MOST_PATH = 1023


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
    # Nothing has a shorter way than the root and what was moved up already.
    near = {str(root)}
    while waiting:
        folder = waiting.pop()
        with os.scandir(folder) as entries:
            children = list(entries)
        longest = max((len(os.fsencode(child.path)) for child in children), default=0)
        if longest > MOST_PATH and folder not in near:
            # A name can have 765 bytes, and no path would reach this one from here.
            waiting.append(_move_up(folder, root, near))
            continue
        for child in children:
            unlock(child.path)
            if not child.is_dir(follow_symlinks=False):
                continue
            path = child.path
            if len(os.fsencode(path)) > LONG_PATH:
                path = _move_up(path, root, near)
            waiting.append(path)


def _move_up(folder: str, root: Path, near: set[str]) -> str:
    """Move a folder to the top of the root, under a short name. Returns where it is now."""
    path = str(root / f"moved-up-{len(near)}")
    while os.path.lexists(path):
        path += "-"
    Path(folder).rename(path)
    near.add(path)
    return path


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
