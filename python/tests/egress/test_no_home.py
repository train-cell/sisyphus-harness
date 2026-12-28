"""No test works in the home of the person who runs it: the root `conftest.py` names another one, in
which nobody can make a file."""

import os
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def person() -> Iterator[Path]:
    """The home of somebody, with a short name: in `tmp_path` the address of the kernel would be too
    long, and the program would end for that reason, whatever home it has found."""
    with tempfile.TemporaryDirectory(prefix="person-", ignore_cleanup_errors=True) as folder:
        yield Path(folder)


@pytest.mark.parametrize(
    ("command", "why"),
    [
        ("flags set evolve.observe on", "ERR_CONNECT"),
        ("run hello", "'/dev/null/this-test-has-named-no-home/config/models.json'"),
    ],
)
def test_a_program_started_without_a_word_about_its_home_finds_none(
    command: str, why: str, person: Path
) -> None:
    node = shutil.which("node")
    assert node is not None
    kernel = ROOT / ".cache" / "target" / "debug" / "harness-kernel"
    assert kernel.is_file()
    env = os.environ | {"HOME": str(person), "HARNESS_KERNEL_BIN": str(kernel)}
    ended = subprocess.run(
        [node, str(ROOT / "packages" / "cli" / "src" / "bin.ts"), *command.split()],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert ended.returncode != 0, ended.stdout
    assert why in ended.stderr
    assert list(person.iterdir()) == []
