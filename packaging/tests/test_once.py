"""What several test programs of one run of the check share is made once, and it is whole
(card M8.1). The programs are real processes, as the check starts them."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from functools import partial
from pathlib import Path

import pytest
from once import BY_THE_CHECK, folder_of_the_check, is_the_check, made_once

from conftest import PACKAGING

HERE = Path(__file__).parent
MAKES = """
import os, signal, sys, time
from pathlib import Path
from once import made_once

place, log, end = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]

def make(folder):
    with log.open("a") as told:
        told.write("made\\n")
    (folder / "first").write_text("whole")
    time.sleep(0.5)
    if end == "killed":
        os.kill(os.getpid(), signal.SIGKILL)
    if end == "fails":
        raise SystemExit(3)
    (folder / "second").write_text("whole")
    return {"first": folder / "first", "second": folder / "second"}

found = made_once(place, make)
print(" ".join(path.read_text() for path in found.values()))
"""


def begin(tmp_path: Path, end: str = "well") -> subprocess.Popen[str]:
    return subprocess.Popen(
        [sys.executable, "-c", MAKES, tmp_path / "shared", tmp_path / "log", end],
        env={**os.environ, "PYTHONPATH": str(HERE)},
        stdout=subprocess.PIPE,
        text=True,
    )


def said(process: subprocess.Popen[str]) -> tuple[int, str]:
    out, _ = process.communicate(timeout=60)
    return process.returncode, out.strip()


def times_made(tmp_path: Path) -> int:
    return len((tmp_path / "log").read_text(encoding="utf-8").splitlines())


def test_four_programs_at_once_make_it_once(tmp_path: Path) -> None:
    assert [said(one) for one in [begin(tmp_path) for _ in range(4)]] == [(0, "whole whole")] * 4
    assert times_made(tmp_path) == 1


@pytest.mark.parametrize("end", ["killed", "fails"])
def test_what_a_broken_one_has_left_is_made_anew(tmp_path: Path, end: str) -> None:
    code, out = said(begin(tmp_path, end))
    assert code != 0 and out == ""
    assert (tmp_path / "shared" / "first").exists() and not (tmp_path / "shared.json").exists()
    (tmp_path / "shared" / "of the broken one").write_text("half", encoding="utf-8")
    assert said(begin(tmp_path)) == (0, "whole whole")
    assert not (tmp_path / "shared" / "of the broken one").exists()
    assert times_made(tmp_path) == 2


def test_only_the_files_of_one_check_share(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The folder is made anew by each check. The second look at one file writes beside it, where a
    release of an older check could still lie."""
    monkeypatch.setenv(BY_THE_CHECK, str(tmp_path / "pytest" / "7.json"))
    assert is_the_check() and folder_of_the_check() == tmp_path / "pytest"
    monkeypatch.setenv(BY_THE_CHECK, str(tmp_path / "pytest-again.json"))
    assert is_the_check() and folder_of_the_check() is None
    monkeypatch.delenv(BY_THE_CHECK)
    assert not is_the_check() and folder_of_the_check() is None


def test_the_names_are_the_ones_that_were_made(tmp_path: Path) -> None:
    def make(folder: Path) -> dict[str, Path]:
        (folder / "αρχείο").write_text("α", encoding="utf-8")
        return {"one": folder / "αρχείο"}

    first = made_once(tmp_path / "below" / "place", make)
    assert first == {"one": tmp_path / "below" / "place" / "αρχείο"}
    assert made_once(tmp_path / "below" / "place", make) == first
    assert json.loads((tmp_path / "below" / "place.json").read_text(encoding="utf-8"))


def test_no_test_builds_the_kernel_while_the_check_runs(tmp_path: Path) -> None:
    """Cargo puts the program in its place anew also when nothing has changed, and hundreds of tests
    start it from there at that moment (`step_build_kernel`)."""
    script = "from conftest_archive import debug_kernel; print(debug_kernel())"
    paths = [HERE, PACKAGING, PACKAGING.parent / "python", *sys.path]
    around = {"PATH": "/usr/bin:/bin", "PYTHONPATH": os.pathsep.join(map(str, paths))}
    # Away from the root, whose `conftest.py` is another one.
    asked = partial(
        subprocess.run,
        [sys.executable, "-c", script],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    alone = asked(env=around)
    assert alone.returncode != 0 and "cargo" in alone.stderr, alone
    done = asked(env={**around, BY_THE_CHECK: str(tmp_path / "pytest" / "7.json")})
    assert done.returncode == 0, done.stderr
    assert Path(done.stdout.strip()).name == "harness-kernel"
