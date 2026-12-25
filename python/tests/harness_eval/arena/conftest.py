"""What the tests about shut folders leave behind."""

from __future__ import annotations

import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

import pytest
from harness_eval.arena.rights import unlock


def open_below(folder: Path) -> None:
    """Give what stands below a folder back to its owner. No link is followed: some tests set
    links to folders that are not theirs. What lies too deep for a path, or ends right now, is
    left as it is: this only helps pytest to clean up, and it says nothing about a test."""
    found: list[tuple[str, bool]] = []
    with suppress(OSError), os.scandir(folder) as entries:
        # The kind of an entry comes from the folder above it, so it needs no right on the entry.
        found = [(entry.path, entry.is_dir(follow_symlinks=False)) for entry in entries]
    for path, is_folder in found:
        with suppress(OSError):
            unlock(path)
        if is_folder:
            open_below(Path(path))


@pytest.fixture(autouse=True)
def opened_again(tmp_path: Path) -> Iterator[None]:
    """pytest removes the folders of old runs later, and it cannot remove one that has a mark, an
    access list or no rights. So each test opens its own folder when it ends, also when it fails.
    `chmod -R` is no help here: it changes what a link points to."""
    yield
    open_below(tmp_path)


@pytest.fixture
def short_path() -> Iterator[Path]:
    """The name of a socket may have about a hundred letters, and a folder of pytest has more."""
    folder = Path(tempfile.mkdtemp(prefix="arena-", dir="/tmp"))
    yield folder
    shutil.rmtree(folder)
