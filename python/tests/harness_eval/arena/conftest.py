"""What the tests about shut folders leave behind."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.arena.rights import unlock


def open_below(folder: Path) -> None:
    """Give what stands below a folder back to its owner. No link is followed: some tests set
    links to folders that are not theirs."""
    with os.scandir(folder) as entries:
        # The kind of an entry comes from the folder above it, so it needs no right on the entry.
        found = [(entry.path, entry.is_dir(follow_symlinks=False)) for entry in entries]
    for path, is_folder in found:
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
