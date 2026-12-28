"""No test works in the home of the person who runs it: the root `conftest.py` names another one, in
which nobody can make a file."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.parametrize("command", ["flags set evolve.observe on", "run hello"])
def test_a_program_started_without_a_word_about_its_home_finds_none(
    command: str, tmp_path: Path
) -> None:
    node = shutil.which("node")
    assert node is not None
    kernel = ROOT / ".cache" / "target" / "debug" / "harness-kernel"
    env = os.environ | {"HOME": str(tmp_path), "HARNESS_KERNEL_BIN": str(kernel)}
    ended = subprocess.run(
        [node, str(ROOT / "packages" / "cli" / "src" / "bin.ts"), *command.split()],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert ended.returncode != 0, ended.stdout
    assert list(tmp_path.iterdir()) == []
