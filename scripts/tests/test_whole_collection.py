"""Whoever starts pytest without naming a file gets every test of the settings, although some files
in different folders have the same name (`conftest.py`). One file alone is read as ever."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from harness_dev.repo import tracked_and_new_files
from harness_dev.steps import PYTHON, forgotten

REPO = Path(__file__).resolve().parents[2]


def run_pytest(root: Path, *words: str) -> subprocess.CompletedProcess[str]:
    env = {key: value for key, value in os.environ.items() if "PYTEST" not in key}
    command = [sys.executable, "-m", "pytest", *words]
    return subprocess.run(command, cwd=root, env=env, capture_output=True, text=True, check=False)


def test_without_a_name_every_file_of_the_settings_is_collected() -> None:
    done = run_pytest(REPO, "--collect-only", "-q")
    assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-3000:]
    collected = {line.rsplit(": ", 1)[0] for line in done.stdout.splitlines() if ".py: " in line}
    names = forgotten(PYTHON, tracked_and_new_files(REPO), set())
    # The tests of the release import each other by their short names. They are started one by one.
    assert collected == {name for name in names if not name.startswith("packaging/")}


@pytest.fixture
def small_tree(tmp_path: Path) -> Path:
    """Our settings, two files of one name, and the tests of a release with a helper beside them.
    Each test says under which name its file was read."""
    for name in ("conftest.py", "pyproject.toml"):
        shutil.copy(REPO / name, tmp_path / name)
    for name in ("python/tests/a/test_same.py", "python/tests/b/test_same.py"):
        path = tmp_path / name
        path.parent.mkdir(parents=True)
        path.write_text("def test_name():\n    print('read as', __name__)\n", encoding="utf-8")
    for name in ("scripts/tests", "docs/guides/check/tests", "packaging/tests"):
        (tmp_path / name).mkdir(parents=True)
    release = tmp_path / "packaging" / "tests"
    (release / "helper.py").write_text("WORD = 'read as'\n", encoding="utf-8")
    text = "from helper import WORD\n\ndef test_name():\n    print(WORD, __name__)\n"
    (release / "test_release.py").write_text(text, encoding="utf-8")
    (release / "test_second.py").write_text(text, encoding="utf-8")
    return tmp_path


BOTH = ["python.tests.a.test_same", "python.tests.b.test_same"]


@pytest.mark.parametrize(
    ("named", "read"),
    [
        ("", BOTH),
        ("python/tests", BOTH),
        ("python/tests/a/test_same.py python/tests/b/test_same.py", BOTH),
        ("python/tests/a/test_same.py", ["test_same"]),
        ("python/tests/a/test_same.py::test_name", ["test_same"]),
        ("packaging/tests", ["test_release", "test_second"]),
        ("packaging/tests/test_second.py", ["test_second"]),
    ],
)
def test_only_many_files_get_a_name_with_their_folders(
    small_tree: Path, named: str, read: list[str]
) -> None:
    done = run_pytest(small_tree, "-s", *named.split())
    assert done.returncode == 0, done.stdout + done.stderr
    lines = done.stdout.splitlines()
    assert [line.split("read as ")[1] for line in lines if "read as " in line] == read
