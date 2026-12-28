"""Test support: makes the packaging modules importable. It replaces nothing of ours."""

from __future__ import annotations

import shutil
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from installed import Computer

PACKAGING = Path(__file__).resolve().parents[1]
ROOT = PACKAGING.parent
if str(PACKAGING) not in sys.path:
    sys.path.insert(0, str(PACKAGING))


# A home of the kernel is a folder whose socket path must stay under 104 bytes: the homes of the
# tests are made in the short folder of the system, not under the long folder of the test run.
_HOMES: list[Path] = []


def short_home() -> Path:
    folder = Path(tempfile.mkdtemp(prefix="sl"))
    _HOMES.append(folder)
    return folder


@pytest.fixture(scope="session")
def release_folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """One folder for the whole run, so that the files of the tests share one release."""
    return tmp_path_factory.mktemp("whole")


@pytest.fixture(scope="session")
def computer(release_folder: Path, tmp_path_factory: pytest.TempPathFactory) -> Computer:
    """The whole release, installed by the kit that lies beside its archive."""
    # These two import this file.
    from conftest_archive import whole_release
    from installed import Computer, Life

    dist = whole_release(release_folder)[1]
    life = Life.begin(tmp_path_factory.mktemp("computer"))
    words = ("--archive", dist["archive"], "--sums", dist["sums"], "--place", life.place)
    done = life.run(dist["installer.py"], "install", *words)
    assert done.code == 0, done.err
    return Computer(life, life.place.resolve() / "versions" / "0.1.0")


@pytest.fixture(autouse=True, scope="session")
def _remove_short_homes() -> Iterator[None]:
    yield
    for folder in _HOMES:
        shutil.rmtree(folder, ignore_errors=True)
