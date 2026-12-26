"""The page of the stored files, and a copy of every file that it is made from and checked with, so
that a test can change one of them. The code is always the real one."""

from __future__ import annotations

import shutil
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_experiments.final.build import build_text
from harness_experiments.final.sources import CLAIMS, PLAN, README, TRACES
from harness_experiments.kernel import ROOT

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
FOLDERS = (
    *("evals/dev/arms/recorded", "evals/experiments/recorded", "evals/experiments/final"),
    TRACES,
)


@pytest.fixture(scope="session")
def page() -> str:
    """The page as `build` makes it now from this checkout."""
    return build_text(ROOT, NOW)


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    root = tmp_path / "checkout"
    for folder in FOLDERS:
        shutil.copytree(ROOT / folder, root / folder)
    for name in {README, PLAN, *(claim.file for claim in CLAIMS if claim.file)}:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, root / name)
    return root
