"""Helpers for the script tests. Planted secrets are put together at run time, so that the scanner
does not find them in this repository."""

import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def sandbox_repo(tmp_path: Path) -> Path:
    """A small git repository with our policies and scripts, and one harmless source file."""
    root = tmp_path / "repo"
    for name in ("scripts", "policy", "reuse"):
        shutil.copytree(REPO / name, root / name, ignore=shutil.ignore_patterns("__pycache__"))
    manifest = root / "reuse" / "MANIFEST.toml"
    head = manifest.read_text(encoding="utf-8").split("[[file]]")[0]
    manifest.write_text(head.rstrip("# \n") + "\n", encoding="utf-8")
    shutil.copytree(
        REPO / "python" / "harness_eval" / "stub_audit",
        root / "python" / "harness_eval" / "stub_audit",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    (root / "python" / "harness_eval" / "__init__.py").write_text("", encoding="utf-8")
    (root / "docs").mkdir()
    shutil.copy(REPO / "docs" / "PLAN.md", root / "docs" / "PLAN.md")
    for command in (
        ["init", "-q", "-b", "main"],
        ["config", "user.name", "harness-build"],
        ["config", "user.email", "build@localhost"],
        ["config", "commit.gpgsign", "false"],
        ["add", "-A"],
        ["commit", "-q", "-m", "start"],
    ):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return root
