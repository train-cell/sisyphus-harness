"""Fixtures for the protocol tests. The helpers are in protocol_fixtures.py."""

from __future__ import annotations

from pathlib import Path

import pytest
from tests.harness_protocol.protocol_fixtures import contracts_root


@pytest.fixture(scope="session")
def example_files() -> list[Path]:
    root = contracts_root() / "examples"
    files = sorted(root.glob("**/*.json")) if root.is_dir() else []
    if not files:
        pytest.fail(
            f"no example files under {root}: schemas/ is empty or missing. "
            "Add the schemas (plan M0.2) or set HARNESS_CONTRACTS_ROOT to a folder that has them."
        )
    return files
