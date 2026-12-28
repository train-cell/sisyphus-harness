"""The tasks that nobody has seen, made by the real generator on a computer that lacks a tool."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.prove.tasks import batch_of


def test_a_missing_compiler_is_named_and_not_only_the_tasks_that_want_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An installed program brings no compiler. A list of tasks that fail would tell nobody why."""
    node = shutil.which("node")
    assert node is not None
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "node").symlink_to(node)
    monkeypatch.setenv("PATH", os.pathsep.join([str(tools), "/usr/bin", "/bin"]))
    assert shutil.which("rustc") is None
    with pytest.raises(EvolveFailure) as caught:
        batch_of(tmp_path / "home", "private", "private-1", 80)
    assert caught.value.code == "ERR_BATCH"
    assert "rustc is not on PATH" in str(caught.value)
    assert not (tmp_path / "home" / "evals" / "batches" / "private-1").exists()
