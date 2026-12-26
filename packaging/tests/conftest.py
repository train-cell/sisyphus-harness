"""Test support: makes the packaging modules importable. It replaces nothing of ours."""

from __future__ import annotations

import shutil
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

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


@pytest.fixture(autouse=True, scope="session")
def _remove_short_homes() -> Iterator[None]:
    yield
    for folder in _HOMES:
        shutil.rmtree(folder, ignore_errors=True)
